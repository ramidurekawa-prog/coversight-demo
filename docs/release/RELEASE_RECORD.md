# Production release record

The single record for taking Coversight from demo and pilot code to a
production release. It holds the baseline, the decisions made, the backlog in
risk order, the evidence behind every closed item, the release scorecard and
the handoff note. Update it in the same commit as the work it describes.

The brief is the founder's "Coversight production implementation prompt"
(2026-11-30). Its completion contract is strict: every page 100/100, every
shared gate passing on the release head, staging evidence, then an authorized
production rollout. Nothing here is counted as done without a check that
would fail if the fix were removed.

## 1. Baseline

| | |
|---|---|
| Audited commit | `53b108ae626e271ced9345a980d417fa67a70bee` (main, 2026-11-30) |
| Branch | `claude/project-thread-ufzkoo` |
| Test baseline (this container, default 5 s timeout) | 881 tests in 67 files: 880 pass, 1 times out (`tests/lanes.test.ts`, a 10 s test on a slow machine; CI runs with `--testTimeout=60000` and passes) |
| CI command | `pnpm install --frozen-lockfile && pnpm typecheck && pnpm exec vitest run --testTimeout=60000 && pnpm build` |
| Migration head at baseline | `0015_motionless_doctor_spectrum` |

The audit's own findings list (E01 to E14) is not in the repository and its
link is private, so findings below were re-derived from the brief and
confirmed against the code. Each is numbered `F..` here; map them to the
audit's E-numbers when the audit file is added to the repo.

## 2. Ownership and what needs the founder

| Area | Owner |
|---|---|
| Architecture, contracts, APIs, persistence, security, functional UI, tests, release | Engineering (this workstream) |
| Visual and interaction refinement | UI/UX designer |
| External integrations (Toast, 7shifts, Stripe, Resend, identity provider), business policy, production authorization | Founder |

**Never done without the founder's explicit go-ahead:** merging to `main`,
deploying, applying a migration to production, changing real customer data,
any live financial side effect (Stripe delivery, real invoices).

Note: `vercel-build` runs `pnpm db:migrate` before the build. **Merging a PR
that carries a migration applies it to production on the next deploy.** Every
PR here lists its migrations for that reason.

### Decisions waiting on the founder

| # | Decision | Options | Recommended | Until decided |
|---|---|---|---|---|
| D1 | Which guardrails must be observed for a test to verify | (a) average check and turn time always; (b) per lever; (c) average check only when turn times are not collected | (b), with a written table per lever | The stricter rule holds: a guardrail with no reading makes the test wait and book nothing **Decided 2026-12-02 (Ramidu): (b), a written list per lever.** |
| D2 | Minimum services per checkpoint when a week has closed days | keep 5 of 7; or a share of the room's open days | share of open days, once opening days are a room setting | 5 counted days required **Decided 2026-12-02 (Ramidu): a share of open days.** |
| D3 (decided 2026-12-01 by the founder: show only, do not bill) | Whether before/after results (no control group) may be billed | bill; bill at a discount; show only | show only until finance accepts a policy | Enforced 2026-12-01 (B5.3b) |
| D4 | Accountant and regional roles: exact permissions | as the brief's starting policy | adopt the brief's policy | Owner or admin approves the package; owner finalizes **Decided 2026-12-02 (Ramidu): adopt the brief's policy.** |
| D5 | Review of results verified before this change | dry-run re-evaluation, then mark unsupported ones "pending review" | yes, dry run first | No old record is rewritten **Decided 2026-12-02 (Ramidu): dry run first, then flag.** |

## 3. Decisions made (engineering)

| Date | Decision | Why | Trade-off | How to validate or reverse |
|---|---|---|---|---|
| 2026-11-30 | Forecast results are cached only under an explicit scope (`org:<id>:room:<id>`), keyed by engine version and a fingerprint of every input value; no scope on the server means no shared cache | A slug-and-date key let two tenants with the same room name share a result, and missed corrections | Unscoped server callers recompute; the day loop reuses per derived-room object within a request | `tests/forecast-cache.test.ts`; revert commit `79d5802` |
| 2026-11-30 | A window's **verdict** (verified, inconclusive, no_effect, guardrail_failed) is stored beside its lifecycle **status**; the status enum is unchanged | "rejected" overloaded three different findings, and a cross-zero range could be "verified" | Two fields to keep in step; done in one function (`windowState`) | `tests/proof-verdict.test.ts`; columns are additive |
| 2026-11-30 | Real groups read proof data with `own: true`: only weeks and lever data the room supplied | A new group is created from a copy of the sample, so a baseline could be the sample's numbers | Manual-only groups cannot start lever tests until manual weekly lever inputs exist (backlog B3.2) | `tests/proof-verdict.test.ts` "cannot start a test on sample numbers" |
| 2026-11-30 | Credits are computed as owed less already returned per (test, billed month), at the billed month's fee rate, under a per-group finalize lock | The same reversal was credited again on every later invoice, at today's rate | No separate credit table yet; the invariant lives in `buildInvoice` plus the lock (ledger events are backlog B6.1) | `tests/billing-credits.test.ts` |
| 2026-11-30 | An approval names its month and carries server-stamped totals; finalize refuses a mismatch | A month-less approval approved any month, and a correction after approval still finalized | The sample's demo approval now names its month | `tests/billing-credits.test.ts` |
| 2026-11-30 | One save path (`commitInput`): per room-and-kind advisory lock, a current pointer with a version (`input_heads`), an attempt table unique on (group, person, operation, key) (`input_requests`), audit and an outbox event (`events`) in the same transaction. Replaces are checked against `expectedVersion` (409 on stale); added rows are merged under the lock instead | Two managers could overwrite each other; a retry on another server instance could save twice; follow-up work was lost if the server died after the commit | Pointers are created lazily from history under the lock (no backfill step to interrupt); reads still come from the inputs table until B9.1 | `tests/input-save.test.ts`; additive migration `0017` |
| 2026-11-30 | Outbox consumer (`drainEvents`) claims with a lease and a claim token, retries with backoff, parks dead events; runs after the reply and on every job run | The follow-up to a save must survive a crashed server and a late worker | Handlers must be idempotent; today the only handler drops caches and lets Mise re-read | `tests/input-save.test.ts` "the outbox" |
| 2026-11-30 | Every error reply carries a stable `code` (unauthenticated, forbidden, invalid_input, conflict, unavailable, internal) and a `traceId` on 500s | Callers branched on English sentences; a 500 could not be traced | Additive to the JSON body | `server/session.ts` `errorResponse`; `tests/input-save.test.ts` |
| 2026-11-30 | Action keys can name their `writers`; fences and autonomy are owner, admin, GM; pricing is owner | Room membership alone allowed policy edits through the generic route | A floor manager's save is refused with a plain message; the page does not yet hide the control | `tests/policy-roles.test.ts` |
| 2026-11-30 | Email to an outside address is sent only for an owner, admin or GM of a real group, at most 20 a group a day (`MAIL_DAILY`); anything else is kept as a draft with the reason. Role checks run before a request body is read | An open send route is a spam and phishing risk on Coversight's own sending name | The limit of 20 is a safe starting number, not a product decision: the founder can change it | `tests/mail-guard.test.ts`; no schema change |
| 2026-11-30 | The route list (`docs/release/routes.json`) is the record of who may call what; the test holds the code to it rather than the other way round | A reviewer can read one file; a new route cannot ship unlisted | Role rules still live in each service until B1.3b | `tests/route-matrix.test.ts` |

## 4. Findings, fixes and evidence

Status: **Fixed** (regression test passes on the branch head), **Open**, **Blocked** (names what it waits on).

| # | Finding (confirmed in code at the baseline) | Status | Commit | Check |
|---|---|---|---|---|
| F01 | Forecast accuracy, Service record and model picks cached by room slug + last date + day count: cross-tenant collision, corrections not recomputed (`lib/data/forecast/index.js`, `lib/ai/loop.js`) | Fixed | `79d5802` | `tests/forecast-cache.test.ts` (8) |
| F02 | Service's 10-minute forecast cache returned a kept forecast before the room check and was never dropped on a save | Fixed | `79d5802` | covered by route tests + `server/invalidate.ts` wiring; a direct test is still owed (B2.1) |
| F03 | `windowState` returned verified when the last two checkpoints cleared 5% even if the 90% range crossed zero | Fixed | `b08727b` | `tests/proof-verdict.test.ts` "the audited case" |
| F04 | Missing guardrail readings fell back to the baseline (automatic pass); missing guardrail baseline stored as 0 (zero denominator) | Fixed | `b08727b` | `tests/proof-verdict.test.ts` |
| F05 | Every checkpoint recorded `services: 7` regardless of data | Fixed for Toast-shaped and hand-entered weeks | `b08727b` | `tests/proof-verdict.test.ts` "services are counted from the source" |
| F06 | A real group's test baseline could come from sample weeks copied into it | Fixed for proof | `b08727b` | `tests/proof-verdict.test.ts` |
| F07 | Proof close, reversal and stop were unconditional updates: two runs could both close and notify | Fixed (compare-and-set) | `b08727b` | `tests/proof-verdict.test.ts` "two runs at once" (single-connection PGlite; a two-connection PostgreSQL test is owed, B9.3) |
| F08 | A reversal was credited on every later invoice; credit used today's fee rate | Fixed | `702e466` | `tests/billing-credits.test.ts` |
| F09 | Package approval was group-global: no month, or stale totals, still finalized | Fixed | `702e466` | `tests/billing-credits.test.ts` |
| F10 | `draftInvoice` (run by a GET) could rewrite an invoice finalized a moment earlier | Fixed | `702e466` | `tests/billing-credits.test.ts` "never rewrites it" |
| F11 | Floor managers could change fences and autonomy; admins could change pricing | Fixed | `40a1c2f` | `tests/policy-roles.test.ts` |
| F12 | New real groups are created from a copy of sample observations (`server/team.ts:createOwnOrg`); pages show sample numbers as the group's own until data arrives | Open | | B3.1 |
| F13 | Input commit was not one transaction: check, insert, audit and effects were separate; replay was found through an audit row and an in-process map, so two server instances could commit one attempt twice. The linked-sheet job and the Toast sync wrote the inputs table directly | Fixed | `edc0804` | `tests/input-save.test.ts` (15) |
| F14 | `loadInputs` and `loadBase` read a whole group's history and data, then filter in memory | Open | | B9.1 |
| F15 | First-load failure in `components/engine.js` falls back to browser demo data | Fixed 2026-12-01 (confirmed by trace and in a browser: a 500 on `/api/state` showed the whole sample demo to a signed-in person) | `tests/backend-fallback.test.js`; browser check `outage.js` at 1440 and 390 | B3.5a |
| F16 | Cron runs every tenant in one serial loop; no job leases, retries or dead letters | Open | | B9.2 |
| F17 | No accountant or regional role; owner or admin approves the package the owner then finalizes | Open | | B1.3 (needs D4) |
| F18 | Sous checks AI text by matching numbers, not source-linked fact ids | Open | | B8.2 |
| F19 | Model selection in `select.js` and the benchmark scripts: validation and final evaluation periods to separate | Open (to confirm by trace) | | B8.1 |
| F20 | `GET /api/billing` writes a draft (a read with a side effect) | Open | | B6.3 |
| F21 | Weeks before a real group's own data still hold the sample's values in `history` (only `own` rows are the group's); pages other than proof still read them | Open | | B3.1 |
| F22 | Any signed-in visitor, a "try the sample" guest included, could queue an email to any outside address from Coversight's own sending address, with no limit (`POST /api/outbox`). No screen sends an address today, so this was reachable only by calling the route directly | Fixed | see log | `tests/mail-guard.test.ts` (6) |
| F23 | `GET /api/jobs` gave every member, a one-room floor manager included, what each run found (billing totals, other rooms' counts) and the platform-wide cleanup counts | Fixed | see log | `tests/route-matrix.test.ts` "never what it found" |
| F24 | No list of routes existed, so a new route with no sign-in check or role rule would ship unnoticed | Fixed | see log | `docs/release/routes.json`, `tests/route-matrix.test.ts` (9) |
| F25 | A real group's room with no data of its own was still told (bell and email) what Sous, Trends, Week, the cross-room page and the agent crew "found", all of it read from sample structure | Fixed for notifications (interim) | see log | `tests/mail-guard.test.ts` "only sent about a room's own data" (2). The pages themselves still show sample-shaped numbers: B3.1 |
| F26 | Lost rows under real concurrency: an entry's `created_at` defaulted to `now()`, the moment its transaction began, so a save that waited for the room's lock looked older than the save it waited for. "Newest entry" then named the wrong one and the next save merged against stale rows (8 people adding at once kept 3 rows). Invisible on the single-connection test database | Fixed | see log | `tests/postgres-race.test.ts` (6), run on PostgreSQL 16.15 with 12 connections, three runs in a row |
| F27 | `vercel-build` runs `pnpm db:migrate` on every build, previews included. If the Preview environment's `DATABASE_URL` is the production database, any PR with a migration changes production before it is merged or reviewed. Not verifiable from the repo: asked the founder on 2026-12-01 to check Vercel's environment variables | Open (needs the founder) | | Safe setup: a separate Neon branch for Preview, or no database there. Then migrations run only from a release step the founder approves (B9.5) |

### From the backend status review of 2026-12-01

The founder shared an outside review of main at `eb6666e` (62/100 for a manual-first rollout; no page certified). Most of it matches this record. These points were not recorded before; each was confirmed in the code on 2026-12-01 and is open.

- **F31 A save with no version check is accepted.** `saveInput` in `server/org.ts` compares `expectedVersion` only when the caller sends one (`expectedVersion != null && ...`), and a request key is optional. A browser or script that sends neither replaces the list with last-write-wins. Fix: require both on every replace from a signed-in screen; jobs name their own. Backlog B3.3e.
- **F32 A verified result stands when a later weekly re-check has no guardrail reading.** `reverify` in `server/proof.ts` notifies ("The result stands for now") and leaves it verified, with no limit on how many weeks. Whether it should move to "pending review" after N missing weeks is a policy call: added to D1.
- **F33 (fixed 2026-12-01, no migration) Billing writes on a read.** Now `previewInvoices` in `server/billing.ts` works the month out and stores nothing; the draft row is written only by the monthly job, Recalculate and finalize. Test: `tests/billing-credits.test.ts` (table unchanged after a look; same figures as the stored draft; a final invoice shown as finalized; the GET has no write). Before: `GET /api/billing` calls `draftInvoice` for the current month on every look. A read should not change stored rows; two people looking at once both write. Fix: draft in the monthly job and on an explicit action, read-only GET. Backlog B6.
- **F34 The owner's export leaves records out.** `exportOrg` in `server/team.ts` has no invoices (or invoice lines and credits), and is assembled from separate queries with no snapshot, so it can mix moments. Fix: add billing records and read in one repeatable-read transaction. Backlog B1.7.
- **F35 (fixed 2026-12-01, no migration) A real group's finding or packet link may not open.** Now the finding route renders ids on demand, and Finding and Packet say "We couldn't find that" for an id the group does not have instead of opening the first one (which they did before, silently; an empty room crashed). Test: `tests/id-routes.test.js`; browser check at 1440 and 390. Left: the page agent strip above still offers its usual move on a not-found screen. Before: `app/finding/[id]/page.tsx` sets `dynamicParams = false` and pre-builds only `FINDING_IDS`, which come from the sample seed (`lib/pages.js`); `PACKET_IDS` likewise. A finding or test packet whose id the sample does not have is a 404 on a direct link or reload. Fix: allow dynamic ids and let the screen say "not found" from the group's own data. Backlog B7.
- **F37 Every real result is before/after today.** `runProof` in `server/proof.ts` calls `windowState` without `controls`, and nothing on the server writes a checkpoint's `controlDelta`; only the sample seed has them. The levers do name a comparison inside the room (`controlNote` in `lib/data/levers.js`: other roles, other days, the rest of the menu), but it is not measured. With D3 decided as show-only, no real result is billable until that comparison is measured (B5.3a), and the founder was told so on 2026-12-01.
- **F36 The public demo URL has no database (as reported by the review; not re-checked from here).** Its health route answered `database: not configured`, so that address runs the browser-only sample. The founder said Preview uses the production database (F27), so which address is the database-backed one, and which one clients get, needs the founder's answer.

### From walking the manual loop in a browser, 2026-12-01

A blank group (`OWN_DATA_GROUPS=1`, local database), Data page: enter a day, correct it, enter two more, then read Today, Service and Day by day, at 1440 and 390 wide. Entering, correcting (the review says "1 value you're changing") and adding days all save and are kept. What was wrong:

- **F38 (fixed, no migration) The Data page redrew forever on a room with no entries.** `useStaffingInputs` returned a new `{}` each render, and an effect that depended on it set state ("Maximum update depth exceeded"). Now one stable empty object.
- **F39 (fixed) "4 of 4 checks green" with nothing checked.** `serviceChecks` in `lib/data/touches.js` passed every check a blank room had no data for ("Slowest hour -Infinity min"). A check now exists only when its data does.
- **F40 (fixed) "Everything looks on track" after one typed day.** Today now says how many days are in until a week is complete; the top bar's "Data up to date" waits for the same.
- **F41 (fixed) "2 verified savings stay frozen" on the save review for a group with none.** The pill counted the two frozen figures. It now shows only when there is a verified amount.
- **F42 (fixed) Service described a restaurant's own room as the sample** and ran it on the sample's fixed 7:15 pm clock.
- **F43 (fixed) Typed days did not show on Day by day.** A restaurant with no Toast saw "No days yet", then a note that its days were saved elsewhere. Now a group on its own data sees its typed days there (`typedDay`, `withTyped` in `lib/data/page/daily.js`; `server/page/daily.ts` `loadDaily`, `loadDay`), marked "Your data, as entered", with a line saying hours, checks and dishes come from Toast. A day Toast holds is never replaced by a typed one. A missing guest count is unknown in every total, never zero. A copy of the sample keeps the sample's Day by day. No schema change. Protected by `tests/page-daily.test.ts` ("days typed on the Data page", 5 tests).
- **F44 (fixed) The save review named a week by a raw date** ("the week of 2026-11-25"). Now "the week starting Nov 20" (`extraChecks` in `lib/data/page/inputs.js`). Protected by `tests/own-staffing.test.js`.
- **F45 (fixed) Sous on Data suggested "Fill in 27 missing days"** to a restaurant that started today. `dataChecks` in `lib/ai/loop.js` now counts gaps only from the first day on file.

Second walk, the same blank group with two full weeks of sales, guests and labor typed in and no recipe costs (so food cost is unknown):

- **F46 (fixed, no migration) An unknown cost was printed as zero.** JavaScript arithmetic on a `null` food cost gave "$0", "0.0%" and verdicts built on them: Today ("Left after food & labor $0", "Food cost 0.0%"), This Week (prime cost "$0 food + ...", the food tile "Working for you $0", "Together you kept"), Meeting ("Contribution after food and labor $0"), Lever Check's week strip. Each model now carries unknown as unknown (`known: false`, `null`), and each page shows a dash and what to add. `tests/own-partial.test.js` pins it.
- **F47 (fixed) "In the green" and "Everything looks on track" with a cost never checked.** The Scoreboard marks a steady room with no countable contribution "Not enough data yet"; Today says "Nothing needs you yet" and names what to add.
- **F48 (fixed) Typed data labelled as the sample.** Today's tile sources and the Trends header said "Sample restaurant data" / "sample data" for a room on its own typed data.
- **F49 (fixed) The Data page listed "Staff schedule: Starter data, Ready"** (and daily sales, guests by hour) for a blank group whose panel above said the same things were missing. On a room on its own data an empty kind is now "Nothing entered yet · Not started" (`sourceOf`, `kindStatus`); the profile reads "From when you set up the restaurant". The save review no longer says rows "update matching sample rows" to a real group. Protected by `tests/own-staffing.test.js`.
- **F50 (fixed) "A normal week" was one week** when only two are on file. Lever Check's lines now name the comparison they used (`vitals.normal`: "last week" when the comparison is last week); `tests/own-levers.test.js` fails if it drifts. The page header reads the same value.
- **F51 (fixed) Lever pages failed or showed sample content on a room's own data.** Menu, Supplier prices, Food used, Giveaways and Sales channels were written for the sample. On a restaurant's own room with none of that lever's data, three threw ("This page didn't load"). Now the shell shows "Add X to see this" (`components/screens/lever-empty.jsx`, `leverGate`), on the same rule Lever Check uses for "No data yet" (`leverNeeds`), with a button to the Data page. Page files untouched except Giveaways. Protected by `tests/own-levers.test.js`.
- **F52 (fixed) Giveaways threw once register exceptions were typed in**, and told every group the sample's Walnut Creek comp story with a link to a sample packet. It read a sample test (`wc-comps`) a real group does not have. That card now renders only where that test exists; the chart waits for two weeks holding both sales and exceptions; "from Toast" reads "you entered" for typed data. Protected by `tests/own-levers.test.js` (source check).
- **F53 (fixed) The "This page didn't load" screen offered "Reset the demo: puts the sample restaurant group back"** to a real group (`app/error.tsx`). For a signed-in group the button only clears what the browser remembered and reloads from the server, so it now says "Reload from my account" and that the data is in the account. The browser-only demo keeps its wording. Protected by `tests/own-levers.test.js` (source check). Not opened in a browser: the screen only shows when a page throws.
- **F54 (open) Supplier prices and Food used show sample invoices and counts to a Toast room** with a warning line, rather than the gate. Not changed here (Toast rooms are not `ownBase`).
- **F55 (fixed) Today asked a dinner-only restaurant to "Add past lunchs by hour"** while the Data page asked for dinners. A cook scheduled from 3 pm overlaps lunch's last hour, and that alone made lunch a service to check. A service with no history and no servers scheduled is now closed (`staffingDecision`). Plurals fixed ("lunches"). Protected by `tests/own-staffing.test.js`.
- **F56 (fixed) Service said "No dinner history yet" with four Tuesday dinners typed in.** A plan needs 20 busy hours across all days; fewer than that read as nothing entered. Service now says the dinners are saved and more busy hours are needed (`typedServiceDays`), as the staffing panel already did. The Guests by hour blurb no longer promises a staffing check from three days. Protected by `tests/own-staffing.test.js`.
- **F57 (fixed) Today showed the Covers tile twice** on a room on its own data with no count tonight, and printed weekly guests as "1267". The sixth tile is now "Dinner pace" with what it needs; counts use separators. Protected by `tests/own-staffing.test.js`.
- **F58 (fixed) Labor showed "No hourly data" for every day, and "Sample restaurant group" in its footer, after a schedule and guests by hour were typed.** The page only read Toast's hours; a room on its own data fell through to the sample's path. Now a room on its own data reads its own hours (`tonightPlan` reads typed guests by hour first, as Service does), is never labelled sample or Toast, and its empty state points at Guests by hour on the Data page. A typed room's server wage is the average of its own schedule's server rates, or unknown; never a default. Approving a cut from Labor stays Toast-only. Staff still says nothing there is typed in (by design). Protected by `tests/own-staffing.test.js`.
- **F60 (fixed) Labor and Service gave two answers on the same hours.** Labor sized servers needed to a typical week and Service to the busiest recent week, so one Tuesday could read "Matches demand" on Labor and "Add 1 server" on Service. `tonightPlan` now takes each hour's servers needed from `servicePlan` (no Covercast) for that hour's lunch or dinner; `tests/own-staffing.test.js` fails if they drift. Still open: with Covercast on (Toast rooms), Service sizes to Covercast's plan and Labor does not.
- **F59 (fixed) The upload review offered a real group "Replace the sample menu with these dishes".** The switch now reads "Replace your whole menu" (and "your whole team") on a room on its own data (`replaceCopy` in `lib/data/ingest.js`). Protected by `tests/own-staffing.test.js`.
- **Not walked yet:** recipes, invoices, counts, channels, schedule, hourly guests, uploads and paste on a blank group; the lever pages beyond Labor; anything on a phone beyond load and sideways scroll.

## 5. Backlog, in the order it will be worked

Each item: the invariant, where it lives, and the test that closes it.

### Stage 1. Tenant and financial boundaries

- [x] B1.1 Forecast cache isolation (F01, F02).
- [x] B1.2 Proof verdict, guardrails, services, own data (F03 to F07).
- [x] B1.4 Credits once, approval bound to month and totals (F08 to F10).
- [x] B1.5 Policy writers on action keys (F11).
- [x] B1.3a Route list: `docs/release/routes.json` names all 79 route methods with sign-in kind, roles and scope. `tests/route-matrix.test.ts` fails on an unlisted route or method, on a sixth route that answers without a session, on any session route that does not answer 401 with none, on a role the list leaves out not getting 403, and on a one-room person reading another room. (F24)
- [ ] B1.3b Roles: add `accountant` and `regional` (additive enum migration) and move the per-service role checks into one permission registry and policy function. Add action keys and jobs to the machine-readable list. Per-route write tests across rooms (today the cross-room check covers reads; writes are covered service by service). Needs D4.
- [ ] B1.6 Classify every `ACTION_KEYS` entry (preference, room data, work decision, policy, staffing approval, proof, pricing, finance); move queue, approvals and `service.night` behind typed commands; shrink `/api/actions` to settings and preferences.
- [ ] B1.7 Output shaping audit: state, input save and undo replies, Staff, Daily, activity, notifications, exports and AI prompts per role; no invite tokens or credentials in normal responses.
- [ ] B1.8 Invites bound to a verified matching email; last-owner protection inside the membership transaction; session revocation and offboarding; tenant switch clears browser state and discards late responses.
  - [x] B1.8a (done 2026-12-01, no migration) Last-owner protection. Before: `updateMember` and `removeMember` checked "is there another owner" and then wrote, outside a transaction, so two owners demoting or removing each other at the same moment both passed the check and the group was left with no owner (nobody able to manage it). They also trusted the role in the caller's session. Now every membership change runs in one transaction behind a per-group lock (`changingMembers` in `server/team.ts`) and is judged on the acting person's role as stored at that moment; someone whose access was just removed is refused. Test: `tests/postgres-race.test.ts` (two owners, remove and demote, six rounds on real PostgreSQL: exactly one succeeds and one owner remains).
  - [x] B1.8c (done 2026-12-01, no migration) Browser storage belongs to one person in one group. Before: unsaved Data rows, save attempts, meeting notes and daily entries were kept in the browser under a room id only, and room ids repeat across groups (every copy of the sample has the same ones). Sign-out cleared only the room in view. So on a shared browser the next person, or the same person after switching group, could be shown the last group's unsaved rows. Now `lib/client/tenant-storage.js` stamps the browser with person and group; when either changes, the load clears what was left before anything reads it, sign-out clears it, and the Data page reads nothing until the owner is known. Preferences (theme, layouts) stay. `tests/tenant-storage.test.js` also fails if a new browser store is added without being listed. Browser check: second person on the same browser, cookies cleared without signing out, started clean. Rollback: revert the commit. One-time effect: a signed-in browser loses unsaved Data drafts once, on first load after release.
  - [ ] B1.8b Still open: invites bound to a verified matching email, session revocation on removal, discarding a late response that arrives after a group switch.
- [ ] B1.9 SSO, MFA policy, provisioning. **Blocked** on an identity provider for staging (founder).

### Stage 2. Forecast cache and data isolation (remaining)

- [x] B2.1 (done 2026-12-02, tests only) Direct tests for `covercastFor` in `tests/covercast-for.test.ts`: room check before the cache, one group never gets another's forecast for a same-named room, a save drops that room only, a save during the work wins, a new day or ten minutes works it out again. Removing the room check or the save check fails two of them (tried).
- [ ] B2.2 Revision-keyed artifacts once input versions exist (B3.3): cross-instance staleness is currently bounded by the 10-minute limit.
- [x] B2.3 (done 2026-12-01) Response caching: audited every route under `app/api`; only the export set a cache header. `next.config.ts` now sends `Cache-Control: private, no-store` on every `/api/` reply, plus `X-Content-Type-Options: nosniff` and `Referrer-Policy` on everything. Checked on the built app (`next start`): state, tasks, export and cron replies all carry it. `tests/response-headers.test.ts` fails if the rule goes or a route asks for caching. Pages themselves are static shells cached by the CDN and hold only the sample's first paint (see F30).

### Stage 3. Manual inputs, canonical data, sample separation

- [ ] B3.1 Real groups start empty (configuration and schemas only); demo data lives only in sample groups. Dry-run migration report for existing real groups (provenance, never numeric equality). Model and pages must render empty and partial rooms honestly. (F12, F21)
  - [x] B3.1a Interim guard: `notify()` holds every figure-based note (`week`, `portfolio.*`, `trends.*`, `agent.*`, `sous.noticed`) for a real group's room until it holds an input, a POS day or a hand-entered day (`roomsWithOwnData`). Narrow on purpose: one own row lets notes through while most of the room is still sample-shaped. (F25)
  - [x] B3.1a2 Interim label: a real group's room says "Sample numbers" (no data of its own) or "Partly sample numbers" (some) in the top bar, and in one line above the page on a phone, from `lib/data/own.js` `provenance()`. It never says a real room is all its own until B3.1b can prove it per kind. Checked in Chromium at 1440 and 390 wide against a local PostgreSQL: sample group, new real group, real group after one saved row; no page errors, no sideways scroll.
  - [x] B3.1b Decision (founder, 2026-12-01): the engine first, then honest empty states page by page after PRs 92, 93, 95, 96 merge. No page file is edited for this before then.
  - [x] B3.1c Engine, step 1: `lib/data/empty.js` `emptyRoom(profile)` is a room with the shape every reader expects and no numbers. `deriveRoom` and `deriveGroup` take it without a crash or a NaN: sums are 0, anything divided is null (`ratio`), no findings, plan, queue or alarms, every feed off, every area "Needs your data", and in a group its comparisons are null ("No data") so it is never ranked. No room is created blank yet, so nothing on screen changes. `tests/empty-room.test.js` (7); the sample's pinned figures did not move.
  - [x] B3.1d Engine, step 2 (done 2026-12-01): a room with some of its own data, built on `emptyRoom` (`ownBase`) instead of a rescaled sample template. Rules now in code (`lib/data/apply.js`, `lib/data/model.js`), each with a test in `tests/partial-room.test.js` (25):
    - Each kind adds only the rows entered. Nothing is rescaled (`scaleToMenu` never runs on an own base).
    - Weeks are the dated weeks that were entered (by hand or from Toast), in date order, up to 104. A week nobody entered is not a row, and a week with fewer than 5 days in is not a week.
    - A cost nobody entered is null, never a default: no 0.3 food rate, no sample food-cost rate on uncosted Toast dishes, no $16.50 default pay rate, no channel commission or packaging. `ratio()` and `known()` carry the unknown through, so food, earned, prime cost, contribution and the delivery markup read as unknown until their parts exist.
    - Food for a week is its sales at the menu's own plate-cost rate, only when every dish is costed. Earned needs sales, food and labor.
    - No matched weeks on an own base until they are chosen from its own weeks, so no margin move and nothing claimable.
    - Days and hours are never spread out of weekly totals for an own room (`densify` returns null, as it already did for Toast rooms).
    - Feeds are off except for the kinds entered; areas speak only from entered data.
    - `provenance()` says "No data yet" or "Your data" for these rooms.
    - Also fixed while testing, on main too: the Tables model gave NaN for per-table fit on Toast seatings (no seat count on the seating); it now uses the table's seats.
    - Not done here: nothing creates an own-base room yet (B3.1g), so no screen changes. Readers outside the model (Sous, page models, jobs) still need the same pass (B3.1e). Matched weeks from a room's own history are not chosen yet.
  - [x] B3.1e Engine, step 3 (done 2026-12-01): the readers of a derived room outside the pages take a room on its own data at every stage. `tests/own-readers.test.js` (23) runs 44 readers (Sous facts, moves, board and brief; the day loop; the playbook; understanding; Mise; the casebook; the lever summary, week, today, menu, meeting, data, kitchen, staff, service, staffing and scoreboard models; the test levers; the queue; the readers) on 13 stages (nothing, each kind alone, common sets, a missing week, days with no guest counts, Toast exports) and fails on a crash, a NaN, or text that shows a broken figure. What was wrong and is fixed:
    - Statements made from no data: "nothing unusual, all inside the normal range" with no weeks; "every connected source is up to date" with nothing connected; "nobody's comps are outside the range" with no team; "everything counted is at the expected rate" with no count; "no supplier raised a price" from a single invoice; "leaves about $0 of every $100" when commissions are unknown; "its best week kept $0"; "the average of the four weeks before" with one week before. Each now says what data it needs, or is not said.
    - Levers: `leverReport` leaves out a lever whose data the room does not have (never graded from nothing); Lever Check reads a lever only from rows entered for it and otherwise says what to add (`ownMissing`); a room on its own data stops "waiting" once it holds any data.
    - Crashes on missing guest counts, a missing week, and no price history.
    - A price idea on a dish with no price history now says it uses a typical response, not that "demand barely moved here".
  - [x] B3.1e2 (done 2026-12-01) A group can be created on its own data, behind a switch that is off: `createOwnOrg(db, userId, input, { blank: true })` stores `emptyRoom` rows and none of the sample's metadata (no matched weeks, vendors, recipe map, original menu, address or manager). Nothing calls it with `blank: true` yet, so no group changes. `tests/own-org.test.ts` (4) creates one and runs every server page loader (Today, This week, All rooms, Daily, Meeting, Service, Staff, Staffing, Trends, Covercast, Data) and every nightly job on it, empty and after two weeks of days and a menu are typed in: nothing throws, no NaN, no broken figure, and no sample dish, person, address or vendor appears in any response or notification. Found by reading the output and fixed:
    - `dataEnd()` gave the sample's date (2026-10-25) for a room with days typed in through Nov 29, so the morning brief said "no new week of data for 36 days". It is now the room's last entered day, or null with none.
    - This week said "Labor isn't measured yet: add Toast TimeEntries to replace the starting staff list" for labor typed in by day, and "data runs through null" on an empty room.
    - All rooms said "Connect Toast" and "still shows sample numbers" for a room with its own typed-in weeks. Such a room is now live from its first entered week ("Entered by hand"), and an empty one says "No data yet".
  - [x] B3.1e3 (done 2026-12-01, outside the page files) One check, `onOwnData(room)` in `lib/data/own.js` (Toast exports, or a room built on its own data), replaces "is it Toast" where the choice is between the sample's written content and the room's own: Today's queue (`lib/data/page/today.js`, `server/page/today.ts`, `lib/ai/sous.js`), the day loop's clock and series (`lib/ai/loop.js`), tonight's pace (`today-brief.js`), the kitchen lock, staffing cards, the meeting's provenance, the detection snapshot and Covercast's sample series (`server/forecast.ts`). `staffSource` no longer falls back to the sample's shift trends by room id for an own room. Left as Toast-only on purpose, because they read things only Toast carries: price write-back checks (`lib/data/writebacks.js`, `server/tasks.ts`), the staffing wage label, and Sous's daily series (`server/ai/sous.ts`).
  - [x] B3.1e4 (done 2026-12-01) Covercast reads days typed in on the Data page: `seriesFromDays(room)` in `lib/data/forecast/series.js` (days with sales and a guest count only, marked `manual`, nothing by hour or dish), used by `server/forecast.ts` and the day loop for a room on its own data with no POS pull. With no usable day it is null: no forecast from no data. Tests: `tests/own-shell.test.js`, `tests/own-org.test.ts` (source is `manual`, never `sample`).
  - [x] B3.1e5 (done 2026-12-01) The shell on a room on its own data, checked in a browser (35 pages, empty and with two weeks of days and a menu, 1440 and 390 wide; 68 of 70 loads clean, the other two being the Team page listing the person's own sample group). Found and fixed:
    - Finding F29 (serious): building the figure cards threw on an empty room (`buildDeriv`, a guest count that was null), and the screen kept the sample's numbers under the real group's name on every page. Each card is now built on its own; on a room on its own data a card with no inputs says "No data yet", on the sample a failing card still throws. If a group's data cannot be read at all, the shell shows "could not load" with Reload instead of any numbers (`engine.failed`, `DataFailed`).
    - An empty room said "Everything looks on track" and "Data up to date". Today's headline is now "No data yet." and the header chip is hidden while the room is empty.
    - The header clock showed the sample's moment (Oct 27, 7:15 pm) for a room with typed-in data; it is the real clock in the room's time zone for any room on its own data.
    - The sidebar named the sample's owner ("Maria Reyes, 3 rooms") in a real group; it now shows the person's own role and group.
    - The sample's written approvals no longer load for a room on its own data.
    - Still open, all in page files and left for B3.1f: Today's "On track" chip and "You're caught up" card on an empty room; Lever Check's "Connect your your sales to unlock this"; cards that do not throw may still show $0 and need a card-by-card read.
  - Finding F30 (fixed 2026-12-01, no migration: the cover no longer lifts on a timer. After 4 s it says "Still loading"; the shell lifts it when the load ends; a load with no answer in 20 s ends as the "couldn't load" screen. Test: `tests/backend-fallback.test.js`. Left: the sidebar still shows the sample group's name during the load.) Was: the screens are hidden until the group's data has loaded (`cv-pending` in `app/layout.tsx`), but that fails open after 4 seconds, and what is underneath is the sample. On a load slower than 4 seconds a real group would see sample content until its own arrives. Options: keep hidden with a visible "Loading" for groups known to be real, or render nothing of the sample for signed-in real groups. Not built.
  - Finding F28 (2026-12-01, existing behavior on main): a real group created today copies a sample room's location row, so its stored location carries the sample's street address, city and state, and its rooms keep the sample's menu, team, invoices and 52 weeks under their own name. `blank: true` stores none of it. Evidence: `server/team.ts` `createOwnOrg` (the `locs.find(...)` spread and the template loop); `tests/own-org.test.ts` first test asserts the opposite for the blank path.
  - [ ] B3.1f Pages: each page shows what it needs, in place (after the open page PRs merge).
    - [x] Today (2026-12-01, after PR 92 merged): the status chip and the to-do card say "No data yet" on an empty room (were "On track" and "You're caught up"); the page reads the room's own data with `onOwnData`, so a typed-in room gets the real clock and live reads, not the sample's evening. Browser-checked at 1440 and 390, empty and with data.
    - [x] Lever Check (2026-12-01, no open PR touches it): "Add your sales to unlock this" for data a room enters; "Connect your ..." stays for feeds.
    - [ ] Every other page, as PRs 93, 95 and 96 merge. Seen on Today and not changed: two tiles labelled "Covers" on an empty room.
  - [x] B3.1g1 (done 2026-12-01) The dry run for existing real groups: `ownDataPlan(db)` in `server/own-data.ts`, read at `GET /api/cron/own-data-plan` with the cron secret. For each real group and room it gives what was entered (rows by kind), what the screens show today, what they would show built on only what was entered (both from `deriveRoom`), and what is stored against today's numbers (tasks, test windows, saved decisions, invoices, POS days). It writes nothing (`tests/own-data-plan.test.ts` compares every org, room, room-data, input and audit row before and after). Also seen while testing, part of F28: on a group stored as a copy of the sample, a first menu upload is checked against the sample's menu and asks for confirmation.
  - [ ] B3.1g2 **Decided 2026-12-02 (Ramidu): turn blank groups on for new groups now; existing groups stay as they are.** The founder sets `OWN_DATA_GROUPS=1` in Vercel. Also decided: a separate test database for Preview (a Neon branch, `DATABASE_URL` for Preview only, then `MIGRATE_PREVIEW=1`). Earlier note: needs the founder: read the dry run on production, then decide per group (keep tests and invoices as they are, or clear what was built on sample numbers), then set `OWN_DATA_GROUPS=1` for new groups. No conversion code exists yet, on purpose.
  - [ ] B3.1g `createOwnOrg` writes blank rooms; a dry-run report for existing real groups before any of their rows change (needs the founder's go-ahead).
- [ ] B3.2 Manual weekly lever inputs marked as the room's own, so manual-only groups can run tests.
- [x] B3.3 One transactional save: current pointer with a version, attempt table unique on (group, person, operation, key), expected version with 409 on stale replaces, audit and outbox event in the same transaction; undo and reset as new revisions; the linked-sheet job and Toast sync use the same path. (F13)
- [ ] B3.3b Still owed on the save path: the page shows the colleague's change side by side on a 409 (today it says so, reloads their rows and keeps yours in the editor); surface the outbox backlog and dead events on System with an alert (B9.7).
- [x] B3.3c Two-connection PostgreSQL race test for the save path and the outbox, wired into CI with a PostgreSQL 16 service; CI also applies every migration to a clean PostgreSQL. Found and fixed F26. The same file finalizes one month six times at once (one final invoice, one audit entry) and two later months at once after a reversal (one credit): the billing lock from F04 holds on real PostgreSQL.
- [ ] B3.3e Require an expected version and a request key on every replace from a screen (F31). Done 2026-12-01: the engine's own save (Toast import, bring-in) now sends both, as the Data editor already did. Open: Menu's direct save sends neither (its page file waits on PR 95), and the server refusing a replace without them comes after that.
- [ ] B3.3d The same check for other "newest row wins" reads that order by a `now()` default (`actions.at`, `audit_log`): none sits behind a lock today, so none can be reordered the way F26 was, but the whole suite should run on PostgreSQL once (B9.3).
- [ ] B3.4 Daily close path (net sales, guests, hours, labor cost, optional food cost) with source and status per field; time zone and business-day boundary per location; zero vs missing.
- [ ] B3.5 Hydration: outage shows unavailable or the last authorized snapshot with its time; stale data cannot approve. (F15)
  - [x] B3.5a (done 2026-12-01) First load. The browser-only demo is used only when there is no backend: a 404, or the server's own "no database" answer (503 with code `unavailable`), decided by `noBackend()` in `lib/client/backend.js`. Any other failure (500, a bare 503, a dropped connection) marks the load failed, and the shell draws only "We couldn't load your restaurant's data" with Reload: no sidebar, room picker or counts, since those would be the sample's.
  - [x] B3.5b (done 2026-12-01, no migration) A refresh that fails after a good load keeps the last numbers. Before: approving from that old screen went straight to the server. Now `staleRefusal()` in `lib/client/backend.js` holds it in the browser: `createTask` and the `approvals` record refuse, say what time the numbers are from and that nothing was approved, and reload. The server still re-checks price, staffing and send-home approvals. Tests: `tests/backend-fallback.test.js`. Rollback: revert the commit. Not done: only the staffing panel shows the "couldn't refresh" line before a person taps; other pages say it at the moment of the tap. Other saved decisions (fences, plan hours, cleared cards) are not held.
- [ ] B3.6 Shared validation and bounds for paste, CSV, Excel and extracted rows; formula-injection safe exports.

### Stage 4. One action workflow and staffing

- [ ] B4.1 Shared action identity and state machine on the tasks table (typed fields, event history, expected version).
  - [x] B4.1a (done 2026-12-01, no migration) One table of moves, `lib/data/task-state.js`, read by the server and by the browser-only demo. Before: `updateTask` let any task be reopened or cancelled from any state (a verified task, whose change the data confirmed and which may have started a test, could be cancelled; a cancelled one could be reopened beside a newer live task for the same approval), it was not in a transaction, and two people acting at once were last-write-wins. Now: verified and cancelled are final; the row is locked while it moves; the browser sends the status it was showing (`was`) and a task that moved on is refused with 409 `stale_status` and the list reloads; each move is audited with from and to; a malformed id is "no such task", not a server error. Tests: `tests/tasks.test.ts` (7 new), `tests/postgres-race.test.ts` (Done and Cancel at the same moment on real PostgreSQL: one wins, one conflict, one log entry).
  - [ ] B4.1b Needs a migration, so it waits for the answer on F27: a version number and an event-history table for tasks, owner and due date as typed columns, and the same moves for meeting actions and Today's cards.
- [ ] B4.2 Service decision snapshot from the server; Today reads the same snapshot. Read 2026-12-01: Today's tonight tile (`server/live.ts`, stored in `service_live`, pace only) and Service's call (`server/page/service.ts`, its own Toast pull kept in memory per server instance) are two reads that can differ, and Service's cache is not shared across instances. Both exist only with Toast connected; a manual-first room has neither conflict (Service says not connected, Today uses the manager's count). So this follows the manual loop's end-to-end check, not before it. Plan when taken: store Service's computed value in `snapshots` (kind `service:<meal>`, no migration), serve it to every instance inside its lifetime, and have Today's live reply carry that call.
- [ ] B4.3 Approval re-checked on server truth; held with "what to enter" when data is stale.
  - [x] B4.3a (done 2026-12-01, no migration) A price task is written by the server. Before: `price:<dish>:<price>` was checked against the fence on the server, but the task's title, system and steps were stored exactly as the browser sent them, so the person doing the work could be told a price the server never checked (an older screen, or anything posted to `/api/tasks`). A malformed price such as `4.4.4` also slipped past the fence, because the percentage it was compared with was not a number. Now `priceText` writes the title and the dollar figures from the price on file and the approval id; rows from the browser that carry money are dropped and plain notes are kept; a price that is not a positive number, or the price the dish already has, is refused. Staffing (`shift:`) already worked this way. Tests: `tests/tasks.test.ts` (2 new).
  - [ ] B4.3b Still taken from the browser as sent: the text of every approval that is not `price:`, `shift:` or `cut:` (for example a par change or a reason-code change). Each needs a server-side builder for its steps, or to be marked as a person's own note. Also open: holding an approval with "what to enter" when the data under it is stale, for levers other than price and staffing.
- [ ] B4.4 Meeting and Plan outcomes reference one action; reassign on access loss.

### Stage 5. Proof (remaining)

- [ ] B5.1 Registered measurement plan frozen at start; immutable result versions with observation revisions; replay test.
- [ ] B5.2 Dry-run review of previously verified records (D5).
  - [x] B5.2a (done 2026-12-02, no migration) The dry run: `verifiedReview(db)` in `server/proof.ts`, read at `GET /api/cron/verified-review` with the cron secret. Every verified result of every real group is measured again from the data stored today with the gates a new test meets, and comes back as `holds`, `holds_shown_not_billed` (before/after only, D3), `would_be_pending_review` (with the reason) or `cannot_be_read`. It writes nothing (`tests/verified-review.test.ts` compares tests, checkpoints, audit and notifications before and after) and skips the sample.
  - [ ] B5.2b Needs the founder: read the dry run on production; then a 'pending review' state for the ones that do not hold (a new status value is a schema change: ask first).
- [x] B5.3a (done 2026-12-01, no migration, part) A price test is measured against a comparison: the weekly margin of the room's other dishes with price history (`controlSeries` in `lib/data/readers.js`). Its baseline is frozen in the window's `guard.controlBase` when the test starts; each checkpoint stores `controlDelta`; with a reading at every checkpoint the result is difference-in-differences, one missing and it is before/after. Guests trading to another dish raise the comparison, so it errs against the claim. Tests: `tests/proof-comparison.test.ts`. Open: comparisons for overtime, staffing, giveaways and turns need the test to record what it treats (which role, day or person), which is a schema change; menu mix has none by design. Tests already running keep the method they started with.
- [x] B5.3b (done 2026-12-01, no migration) Decision D3 enforced: `billable()` in `lib/data/billing.js`. Only a result whose stored `method` is `diff_in_diff` accrues to an invoice; before/after and results from before methods were recorded are returned as `shownOnly` and never reach a line. A result billed earlier and later reversed still gets its credit. Tests: `tests/billing.test.ts`, `tests/billing-credits.test.ts`. Effect on real groups: from the next draft, verified results measured before/after stop adding to the performance fee; finalized invoices are untouched. Open: say so on the Billing page (its file is being edited by PR 105), and the "books $X a week" wording in the verify notice.
- [ ] B5.3 Guardrail policy per lever (D1); services threshold (D2); billing eligibility by design (D3).
  - [x] B5.3a (done 2026-12-02, no migration) D1: `LEVER_GUARDS` in `lib/data/pilot.js` is the written list. Guest spend (average check) is required on every lever. Turn time is required for Labor, watched for overtime, giveaways, menu price and menu mix (checked when the room has readings; a breach still fails or reverses; no reading does not hold the test up), and not a guardrail for a test that measures turn time. The list is frozen in the test's `guard` when it starts; a test started earlier has no list and keeps both required. `tests/proof-verdict.test.ts` (guardrails by lever) fails if a lever has no list, if guest spend stops being required, or if a missing required reading can verify. Effect to know about: a test on a lever that only watches turn time can now verify, and bill if it has a comparison group, in a room that never collected turn times. The exact table is the founder's to adjust.
  - [x] B5.3b (done 2026-12-02, **no migration after all**) D2: days open a week is an optional field on the Restaurant profile (`openDays`, 1 to 7; the profile is stored as rows, so no schema change). `minServicesFor` in `lib/data/pilot.js` gives the services a checkpoint week needs (5 of 7, rounded up: 7 or 6 open days need 5, 5 need 4, 4 and 3 need 3, 2 need 2, 1 needs 1; unknown keeps 5). Frozen in the test's `guard.minServices` at start; never above 5. `tests/proof-verdict.test.ts` (services a test week needs).
- [ ] B5.4 Reverification that cannot read a guardrail pauses accrual (needs ledger events, B6.1).

### Stage 6. Accounting

- [ ] B6.1 Versioned ledger events; credit application table with a unique constraint; balances from one function.
- [ ] B6.2 Monthly reconciliation with entered P&L totals; frozen package versions; named accountant approval.
- [ ] B6.3 Separate reads from mutations on billing routes. (F20)
- [ ] B6.4 Delivery: explicit "uncertain" state and reconcile before retry.

### Stage 7. Page-by-page acceptance

- [ ] B7.1 Route inventory reconciled with `lib/pages.js` and `app/`; versioned page acceptance matrix (`docs/release/pages.json`) with a test that fails when a route has no record.
- [ ] B7.2 Per page: capabilities, roles, source of truth, states, and an automated check through the production entry point. Authenticated browser coverage on the built app with PostgreSQL.
- [ ] B7.3 Designer handoff: staging preview scenarios, screen map, token map, presentation-change demonstration on Today, Service and Data.

### Stage 8. Forecast evaluation and AI correctness

- [ ] B8.1 Separate fitting, tuning, selection and final evaluation; persisted forecast issuances scored against later observations. (F19)
- [ ] B8.2 Source-linked fact ids for Sous; bounded structured replies; per-tenant and per-actor quotas reserved atomically. (F18)

### Stage 9. Scale, reliability, release

- [ ] B9.1 SQL filters and pagination; current-pointer reads. (F14)
- [ ] B9.2 Job queue with leases, retries, dead letters; cron only enqueues. (F16)
- [ ] B9.3 CI on disposable PostgreSQL matching staging, with real migrations and two-connection concurrency tests. Started: CI has a PostgreSQL 16 service, applies every migration to it and runs `tests/postgres-race.test.ts` (saves, outbox, billing). Still owed: proof close and reversal, action saves, and the whole suite on PostgreSQL once.
- [ ] B9.4 Load harness (10, 50, 100 locations; 50 users; 60-minute hold; 4-hour soak) and the thresholds in the brief. **Blocked** on a staging environment.
- [ ] B9.5 Rollback and restore rehearsal. **Blocked** on a staging environment.
- [ ] B9.6 Security headers, rate and size limits, CSP review. Started with B2.3 (nosniff, referrer policy). Open: a frame policy (needs the founder: is the demo embedded in another site anywhere?), a Content-Security-Policy (the layout has two inline scripts, so it needs nonces or hashes), rate and size limits per route.
- [ ] B9.7 Metrics, alerts, runbook, ownership.

## 6. Release scorecard

Pass needs a check tied to the tested commit, migration and environment. Today nothing has run on staging, so no gate is Pass.

| Gate | Status | What it waits on |
|---|---|---|
| Build and migrations | Fail | Upgrade-from-production-shape and rollback rehearsal not built (B9.3, B9.5) |
| Tenant and roles | Fail (in progress) | Route list and deny-by-default guard in place (B1.3a); B1.3b, B1.6 to B1.8 and staging role journeys open |
| Manual reliability | Fail (in progress) | Save path fixed (B3.3) and raced on real PostgreSQL (B3.3c); B3.1, B3.4, B3.5, B3.6 open |
| Operator loop | Fail | Stage 4 |
| Measurement | Fail (in progress) | F03 to F07 fixed; B5.1 to B5.4 open |
| Finance | Fail (in progress) | F08 to F10 fixed; Stage 6 open |
| AI and forecast | Fail | Stage 8 |
| Reliability and scale | Blocked | Staging environment (founder); B9.x |
| Customer readiness | Fail | B3.1, Stage 7 |
| Backend completeness for every page | Fail | B7.1, B7.2 (0 of N pages recorded) |
| Functional UI and designer handoff | Fail | B7.3 |

**Release status: incomplete.** Pages at 100/100: 0.

## 7. Progress log

| Date | Work item | Status | Commit | Check | Result |
|---|---|---|---|---|---|
| 2026-12-01 | Second walk, two weeks typed with no recipe costs; F46 to F48 fixed, F49 and F50 recorded | Done | see `git log` | Playwright at 1440x900 and 390x844; `vitest run tests/own-partial.test.js tests/own-shell.test.js`; full suite, `tsc --noEmit`, `pnpm build` | 1144 of 1144 (90 files); typecheck clean; build ok |
| 2026-12-02 | Lever pages on a room's own data: gate for five pages, Giveaways crash and sample story (F51, F52); F53, F54 recorded | Done | see `git log` | Playwright at 1440x900 and 390x844 with all five kinds typed; `vitest run tests/own-levers.test.js`; full suite, `tsc --noEmit`, `pnpm build` | see PR 109 scorecard |
| 2026-12-02 | F43 typed days on Day by day | Done | see `git log` | Playwright at 1440x900 (14 days, with and without guest counts) and 390x844 (3 days); `vitest run tests/page-daily.test.ts` (31); full suite, `tsc --noEmit`, `pnpm build` | see PR 109 scorecard |
| 2026-12-02 | Walk of a typed schedule (rates, clock-ins) and guests by hour; F55 to F57 fixed, F58 recorded | Done | see `git log` | Playwright at 1440x900 on a blank group (4 and 10 typed Tuesdays); `vitest run tests/own-staffing.test.js` (8); full suite, `tsc --noEmit`, `pnpm build` | see PR 109 scorecard |
| 2026-12-02 | Walk of paste on a blank group (messy dates, $ and commas, a bad row, a blank guest count); F49 fixed | Done | see `git log` | Playwright at 1440x900: bad row blocks the save with its reason, clean paste saves 3 rows as typed values; `vitest run tests/own-staffing.test.js` (12); full suite, `tsc --noEmit`, `pnpm build` | see PR 109 scorecard |
| 2026-12-02 | Walk of a CSV upload on a blank group (byte-order mark, quoted comma, $ sign, a $0 price); F59 fixed | Done | see `git log` | Playwright at 1440x900: file read as recipe costs, columns confirmed, the $0 row blocks the save with its reason; `vitest run tests/own-staffing.test.js` (13); full suite, `tsc --noEmit`, `pnpm build` | see PR 109 scorecard |
| 2026-12-02 | F58 Labor on typed hours; F60 recorded | Done | see `git log` | Playwright at 1440x900 on a blank group (10 typed Tuesdays, and none); `vitest run tests/own-staffing.test.js` (17); full suite, `tsc --noEmit`, `pnpm build` | see the PR scorecard |
| 2026-12-02 | F60 Labor takes servers needed from Service's plan | Done | see `git log` | `vitest run tests/own-staffing.test.js` (19; the new test fails without the change); full suite, `tsc --noEmit`, `pnpm build` | see the PR scorecard |
| 2026-12-02 | F50 Lever Check names the week it compared with | Done (header waits on PR 113) | see `git log` | `vitest run tests/own-levers.test.js` (9); full suite, `tsc --noEmit`, `pnpm build` | see the PR scorecard |
| 2026-12-02 | B2.1 direct tests for the kept forecast | Done | see `git log` | `vitest run tests/covercast-for.test.ts` (7; two fail with the protections removed); `tsc --noEmit` | 7 of 7 |
| 2026-12-02 | D1 guardrail list per lever (B5.3a) | Done | see `git log` | `vitest run tests/proof-verdict.test.ts` (20); full suite, `tsc --noEmit`, `pnpm build` | see the PR scorecard |
| 2026-12-02 | D5 dry run of verified results (B5.2a) | Done | see `git log` | `vitest run tests/verified-review.test.ts` (5); full suite, `tsc --noEmit`, `pnpm build` | see the PR scorecard |
| 2026-12-02 | D2 services by days open (B5.3b) | Done | see `git log` | `vitest run tests/proof-verdict.test.ts` (24); full suite, `tsc --noEmit`, `pnpm build` | see the PR scorecard |
| 2026-12-02 | Walk of an Excel upload on a blank group (a real .xlsx: date cells, currency formats, a blank guest count, a second tab with a totals row, a notes tab); F44 fixed | Done | see `git log` | Playwright at 1440x900: both data tabs recognised, the notes tab explained, Excel dates saved as the right days, the totals row blocks the save with its reason; `vitest run tests/own-staffing.test.js` (18) | pass |
| 2026-12-01 | Manual loop walked in a browser on a blank group; F38 to F42 and F45 fixed, F43 and F44 recorded | Done | see `git log` | Playwright at 1440x900 and 390x844 on a local database; `vitest run tests/touches.test.js tests/own-shell.test.js`; full suite, `tsc --noEmit`, `pnpm build` | 1133 of 1133 (89 files) before F45, then its 4 files (116) pass; typecheck clean; build ok |
| 2026-11-30 | Baseline recorded | Done | `53b108a` | `pnpm test` | 880 of 881 pass (1 local timeout) |
| 2026-11-30 | Full check on the stage 1 head | Done | branch head | `pnpm typecheck`, `pnpm test`, `pnpm build` | typecheck clean; 915 of 917 pass at the 5 s default, the 2 others (1 slow-machine timeout, 1 older test updated on purpose) pass on rerun with `--testTimeout=60000`; build ok |
| 2026-11-30 | B1.1 forecast cache isolation | Done | `79d5802` | `vitest run tests/forecast-cache.test.ts tests/forecast.test.ts tests/covercast-v2.test.ts` | pass |
| 2026-11-30 | B1.2 proof verdict | Done | `b08727b` | `vitest run tests/proof-verdict.test.ts tests/jobs.test.ts tests/pilot.test.js` | pass |
| 2026-11-30 | B1.4 billing credits and approvals | Done | `702e466` | `vitest run tests/billing-credits.test.ts tests/billing.test.ts` | pass |
| 2026-12-01 | B3.3c save path raced on real PostgreSQL; F26 found and fixed; CI gets a PostgreSQL service and a clean-database migration step | Done | see `git log` | `PG_TEST_URL=postgres://… pnpm exec vitest run tests/postgres-race.test.ts` on PostgreSQL 16.15 (local scratch database, not staging) | 6 pass, 3 runs; all 18 migrations applied to a clean database |
| 2026-12-01 | B3.1e4, B3.1e5 Covercast from typed-in days; the shell on a room on its own data (F29) | Done | see `git log` | `PG_TEST_URL=… pnpm exec vitest run --testTimeout=60000`; `tsc --noEmit`; `pnpm build`; browser sweep `blank-pages.js` on local Postgres | 1048 of 1048 (81 files) before the clock and sidebar change, then the shell tests again (26 of 26); typecheck and build ok; 68 of 70 page loads clean |
| 2026-12-01 | B3.1e2 a group created on its own data (switch off), every server loader and nightly job on it | Done | see `git log` | `PG_TEST_URL=… pnpm exec vitest run --testTimeout=60000`; `tsc --noEmit`; `pnpm build` | 1029 of 1029 (80 files); typecheck and build ok |
| 2026-12-01 | B3.1e readers outside the pages on a room on its own data | Done | see `git log` | `PG_TEST_URL=… pnpm exec vitest run --testTimeout=60000`; `tsc --noEmit`; `pnpm build` | 1025 of 1025 (79 files); typecheck and build ok |
| 2026-12-01 | B3.1d a room on its own data, partly entered, including Toast exports | Done | see `git log` | `PG_TEST_URL=… pnpm exec vitest run --testTimeout=60000`; `tsc --noEmit`; `pnpm build` | 1002 of 1002 (78 files); typecheck and build ok |
| 2026-12-01 | B3.1c engine takes a room with no data; main (PR 97, Tables) merged in, one additive conflict in `server/toast-schema.ts` | Done | see `git log` | `PG_TEST_URL=… pnpm exec vitest run --testTimeout=60000` | 977 of 977 (77 files) |
| 2026-12-01 | B3.1a2 provenance tag for real groups | Done | see `git log` | `vitest run tests/own.test.js` (4); Playwright at 1440x900 and 390x844 on a local scratch database | pass; founder chose "engine now, pages after open PRs" for B3.1b on 2026-12-01 |
| 2026-12-01 | B3.1a figure-based notes held until a room has its own data | Done | see `git log` | `vitest run --testTimeout=60000 tests/mail-guard.test.ts tests/sous.test.ts tests/page-portfolio.test.ts` | 29 pass |
| 2026-11-30 | B1.3a route list and deny-by-default guard; email sending guard; job run details | Done | see `git log` | `vitest run --testTimeout=120000 tests/route-matrix.test.ts tests/mail-guard.test.ts` | 15 pass |
| 2026-11-30 | B3.3 one transactional save, outbox, error codes | Done | `edc0804` | `vitest run --testTimeout=60000 tests/input-save.test.ts` | 15 pass |
| 2026-11-30 | B1.5 policy writers | Done | `40a1c2f` | `vitest run tests/policy-roles.test.ts` | pass |

## 8. Migrations

| Migration | What | Applied to production |
|---|---|---|
| `0016_numerous_mariko_yashida` | `test_windows.verdict`, `test_windows.verdict_reason` (nullable text, additive; old code ignores them) | No. Applies on the first deploy after merge |
| `0017_orange_wraith` | New tables `input_heads`, `input_requests`, `events`; nullable `inputs.version`, `inputs.replaces_id`. Additive, no backfill: pointers are made on first use. Old code keeps working against the expanded schema (it ignores the new tables and columns), so the code can be rolled back with the schema in place | No. Applies on the first deploy after merge |

## 9. Handoff note

- **Branch:** `claude/project-thread-ufzkoo`, from `53b108a`.
- **Done:** B1.1, B1.2, B1.3a, B1.4, B1.5, B3.1a, B3.1a2, B3.1c, B3.1d, B3.1e, B3.1e2, B3.1e3, B3.1e4, B3.1e5, B3.3, B3.3c with regression tests.
- **F27, answered 2026-12-01 (founder): Vercel Preview uses the production database.** Two consequences. (1) `vercel-build` ran `pnpm db:migrate` on every build, so a pull request with a migration changed production when its preview built, before review or merge. Fixed: `server/db/migrate-guard.js` lets only a production deploy migrate (`VERCEL_ENV=production`); a Preview with its own database opts in with `MIGRATE_PREVIEW=1`. `tests/migrate-guard.test.js`. (2) Still open, founder's to do: every preview link reads and writes real customer data, and runs new code against it. Preview needs a database of its own (a Neon branch) before any outside reviewer or designer gets preview links. Until then: no migration is pushed without the founder's go-ahead, and a preview of a PR with a migration will run new code on the old schema (it may error; production is unaffected).
- **Next change:** B4.3 (approval re-checked on server truth) and B4.2, neither needs a migration. B3.1g2 (turn blank groups on) waits on the founder reading the dry run; B4.1b and B1.3b wait on F27 and D4.
- **Known failing check:** none on CI settings. Locally a few forecast-heavy tests pass the 5 s default only on a fast machine; run with `--testTimeout=60000` as CI does.
- **Waiting on the founder:** decisions D1 to D5; a staging environment with PostgreSQL (for B9.3 to B9.5); a staging identity provider (B1.9); the audit file with E01 to E14 to map against F01 to F26.
- **Other open PRs touching nearby code:** 92 (Today), 93 (lever rebuilds), 95 (Menu), 96 (Service graphs), Tables rebuild. This branch changes `server/page/service.ts` (cache guard only) and `components/screens/pages/windows.jsx`, `accountant.jsx` (two small lines each); expect small merge fixes there.
