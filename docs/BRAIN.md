# The brain

Coversight makes operating calls. The brain is what makes each call better
than the last one: every call becomes a decision record (the situation, the
call, what the person did, what was measured), every tap teaches it, and a
change counts only when the data shows it. It is built into the platform, not
a page. Mise (`docs/MISE.md`) is the nightly pass that carries it; "Restaurants
like yours" (`docs/NETWORK.md`) is where records from other groups come back.

Everything here is pure JS under `lib/` and is worked out the same way in the
browser and on the server. Nothing in it invents a figure: counts come from
the saved logs, dollars come from the room's data with their claim strength.

## The parts

| Part | Where | What it does |
| --- | --- | --- |
| Taps | `lib/ai/signals.js` | A capped log of what a person did with each call (shown, opened, approved, edited, set aside), folded into trust per area and kind of move |
| Done or not | `lib/ai/evidence.js` | Whether an approved change shows up in the data, read from the status `server/tasks.ts` `verifyTasks` leaves |
| Kind of place | `lib/ai/formats.js` | One profile per restaurant type: which levers apply, which lead, the calls it can make and the data each needs |
| Learned ranking | `lib/ai/ranker.js` | A small model fitted on the room's own answered calls, used only while it beats the rules |
| The join | `lib/ai/brain.js` | `brainRank()` (the one order of moves), `rankerExamples()`, `applyFormats()`, `brainFor()`, `clientBooks()` |
| Alternating days | `lib/data/switchback.js`, `lib/data/switchback-room.js` | A test one restaurant can run on its own days |
| Standard POS day | `lib/data/pos/` | One day's orders, items, payments and clock-ins in one shape for Toast and Square |
| Past days | `lib/data/shadow.js` | What sizing from the forecast would have saved on the room's past days, Simulated |
| Training export | `lib/ai/training.js` | The shared pool as fine-tuning examples, with a readiness count and a leak check |
| Verified record | `lib/data/verified-record.js` | Verified results for a lender, landlord or buyer |
| GM bonus | `lib/data/gm-bonus.js` | A suggested bonus from a month's verified savings |

## Saved state (no migration)

All in the append-only `actions` table (`server/actions.ts` `ACTION_KEYS`):

| Key | Scope | Who may write | Value |
| --- | --- | --- | --- |
| `brain.signals` | room | anyone in the room | `[{ id, topic, kind, act, at }]`, newest first, at most 400 |
| `brain.format` | room | owner, admin, regional, GM (`policy.write`) | `{ format, at }`, `format` one of `record.js` `FORMATS` |
| `brain.switchback` | room | owner, admin, regional, GM | up to 6 of `{ id, lever, title?, start, weeks, openDays, seed, at, stoppedAt? }` |
| `brain.bonus` | group | owner | `{ pct (0 to 25), at }` |

`sous.calls` entries may also carry `approvalId`, so a call can be tied to the
task its approval made.

## The rules

**Taps.** A tap is a count, never a dollar. `shown` and `opened` count once per
call per day. A call shown on three different days with no answer is
"ignored". A lesson needs three answered calls of that kind. The tap log is
this room's only: it is not part of a decision record and is never pooled.
Agents never write a tap; a person's tap does.

**Done or not.** The brain does not verify anything itself. It reads what the
one verifier found: `confirmed` (the data shows it), `contradicted`,
`not_seen` (marked done, not in the data yet), `waiting` (approved, not made)
or `unknown` (no data can show it). Only prices (Toast paid price) and shifts
(clock-ins) can be checked today. Only `confirmed` is countable. A decision
record carries this as `exec`; a result whose change was not made is "tested,
not confirmed" and never counts as held in the shared playbook.

**The order of moves.** One place: `brainRank()`, called by `roomMoves()` and
`server/ai/sous.ts` after `rankMoves`. In order: the kind of place puts its
lead levers first, then what this person approves or passes on, then the
learned ranking. Nothing urgent ever moves: an open loop, something noticed,
today's own call. The room's notes still have the last word (`respectNotes`).

**The learned ranking's gate.** It needs 55 answered calls. It is fitted on
the first 70% in time and checked on the last 30%, and is used only if it
beats the trust-based rules by `MARGIN` and is clearly better than chance on
calls it never saw. Otherwise the rules stay, and Sous says which is in use
and why (`learn:ranking`). It compares a ranking with rules. It never says a
consultant beats a person or the rules (`LIFT_RESULTS`).

**Kinds of place.** `brain.format` is set by a person and put on the room's
profile in `server/dataset.ts` (`applyFormats()`; the browser applies the same
helper to its dataset), so `formatOf()`, `situationOf()`, the playbook,
`formatCalls()` and `rankByFormat()` all see it. A room with no choice is full
service. No figure depends on it. A call is "ready" only when the room holds
the data it needs; otherwise it says what is missing.

**Alternating days.** For a restaurant with no second site: the change runs on
some days and not on matching days, picked ahead of time from the plan's seed.
It needs 6 matched pairs before any range or dollar is shown. The result
carries the Causal claim and is shown at the cautious end. It books and bills
nothing: `SWITCHBACK_BILLABLE` is false, `bookable()` returns 0, no test window
is opened, and `lib/data/billing.js` bills `diff_in_diff` only. Only levers
whose metric is kept by the day can be read (`readers.js` `dailySeries`,
`DAILY_METRICS`); the rest say so. A day with no reading is listed as missing,
never filled in. What one unit is worth comes from the room's own data or
there is no dollar figure.

**Standard POS day.** `pos-1`: orders, items, payments and clock-ins, money in
dollars, times in UTC. `toExportRows(fromToast(x))` equals `mapToastDay(x)`, so
every lane still ends in the same reader. Orders and clock-ins hold opaque
refs; names sit in `day.people`. Call `withoutPeople()` before a day is pooled
or shared. What a POS does not report is listed in `day.gaps`, never guessed.

**Past days.** `shadowReport()` prices the room's past days with the same
backtest Covercast uses. It is Simulated, needs what a short server-hour costs
(entered by the room, never assumed) and 70 days of covers by hour. Nothing in
it is saved or billed. Sous files it under tests, never under saved.

**Training export.** `exportDataset(pool)` turns shared records into examples
with no group or room id. `toExample()` refuses anything outside the shared
fields, any price lever and any figure that is not a share of sales.
`GET /api/brain/training` returns counts and readiness only, never an example;
per-lever counts appear only once the pool is at the network floor. A model
needs about 10,000 measured results (`TRAINING_MIN`); the export is never
"ready" while a record was refused or `leaks()` finds anything.

**Verified record.** Only test windows that verified, with the invoices' own
accrual, so "to date" equals the invoices to the cent. Reversed results are
listed with their date and stop counting. Before/after-only results are
listed and left out of totals. A sample group's record is stamped "Sample
data" on every line. Claim: Bookable. It is not an audited statement.

**GM bonus.** A suggestion. The owner sets the share (at most 25%) and pays it
themselves. It is a share of one room's verified savings in a month, less the
savings behind any credit returned after a reversal, never below zero.
It is pay about one person, the room's GM, so it follows the rule for a
person's pay (founder, 2026-12-03): the share and the dollars are read only by
a role that reads the books and is given people (`BONUS_READERS` in
`lib/data/gm-bonus.js`: owner and admin). The accountant gets the verified
record with `bonus: null` and no `brain.bonus` in the saved decisions.

**Price levers.** Menu and Channels records never leave the group. Trust on
them is learned from the room's own taps only.

**The network ranking** (`lib/ai/network-ranker.js`, docs/NETWORK_LAYER.md 4.2).
Trained on pooled decision records (label: tested or set aside; outcome
fields are never features). `brainRank()` takes it as `network.ranker`,
passed by the server for a real group's room only, refitted on other groups
only. After the taps it is used *instead of* the room's own learned ranking,
never with it, and only when `pickNetworkRanker()` says it ordered this
room's own answered calls better: from 15 answered calls against the rules,
from 55 on the newest 30% against the better of the rules and the room's own
ranking. Urgent moves never move. With none passed the order is exactly as
before. Every server caller passes the same promoted one for a real group
(`rankerFor()`, refitted on other groups, never for a sample): Sous's context
and nightly watch (`server/ai/sous.ts`, the call log included) and Mise's pass
(`server/ai/mise.ts`), through `roomMoves(d, saved, { network })`. The gate's
own report for the room (`networkPick()` in `lib/ai/room-moves.js`, the same
`pickNetworkRanker()` call brainRank makes) becomes Sous's and Mise's ranking
fact once the room has 15 answered calls. The browser preview passes none, so
its order is what it was.

**The training registry** (`lib/ai/train/`, the `train` job). One registry
per model (`prior`, `ranker`): each nightly attempt is a record (trained on,
held out, value, baseline, decision, reason, `simulated`). A candidate is
promoted only when the pool meets `NETWORK`, it was checked on at least 10
held-out restaurants from 3 groups, and it beats the baseline (and the model
in use) by 5% on them; otherwise it is kept, with the first failed rule as the
reason. A model in use that stops beating the baseline is rolled back. Params
are stored only for a promoted, `shareable()` model; routes return
`registrySummary()` only (`GET /api/network/status`, owner and admin).

## Routes (`server/brain.ts`, read-only, session required)

| Route | Who | Returns |
| --- | --- | --- |
| `GET /api/brain?room=` | anyone with the room in scope, as their role is given the room (no person's rows, no one-person task or call for a floor manager or an accountant) | `{ roomId, format, formatCalls, signals: { count, calls, stats, lessons }, evidence: { counts, checked, rate, rows }, ranker, switchback }` |
| `GET /api/brain/training` | owner, admin (`group.manage`) | `{ version, counts, ready, need, dropped, leaks, say }` |
| `GET /api/brain/verified?format=json\|csv\|text` | owner, admin, accountant (`books.view`) | JSON `{ record, bonus }` (`bonus` is null for the accountant), or the CSV or text download |
| `GET /api/brain/clients` | anyone signed in | `{ asOf, clients }`: each of the person's own groups whose books their role may read, with `weeklyCents` and `monthCents` |

`/api/brain/clients` reads the person's own memberships only, so a group they
are not in cannot appear.

## Sous

New records, each with `say` and `todo`: `know:format` (kind of place),
`learn:signals` (what your taps taught it), `learn:ranking` (which ranking is
in use), `done` (done or not) and `shadow` (past days). Pass `signals`,
`calls`, `day.tasks` and `forecast` (or `shadow`) in `sousFacts()`'s context;
a record shows only when what it is built from was passed in.

## Tests

`tests/brain.test.ts` (PGlite: the saved keys, the routes, Mise) and one file
per module: `signals`, `evidence`, `formats`, `ranker`, `switchback`,
`pos-canonical`, `shadow`, `training`, `verified-record`, `gm-bonus`.

## On screen

The brain has no page of its own. Its pieces sit inside pages that exist
(`components/screens/brain-ui.jsx`):

- **Taps** are recorded by `useTap()` in `components/sous.jsx`: shown (the
  page strip and the Pass's Do now lane, once per call per day), opened (Why
  or a ticket), approved (the move taken up) and aside ("Not for us").
  `edited` has no screen yet: drafts are sent from the person's own mail app.
- **Consultants** (Settings): "Learning from you" and "What kind of place is
  this?" (`brain.format`; the sidebar and the consultant list follow it, and a
  left-out lever page still opens by its URL).
- **Proof**: the alternating-day test for the room in view. A plan can only
  start after the last day already in the data. `switchbackPower()` says how
  small a change it could see, from the room's own past days (Modeled).
- **Getting started**, and Proof before anything is verified: "What we would
  have saved" (`ShadowSaved`), Simulated (`Claim k="sim"`).
- **Accountant**: the verified record download and "Your clients".
  **Billing**: the suggested GM bonus, next to pricing.
- **The Why**: a Sous move that opens another page lands on that page's
  `data-agent-here="<page>"` place (`go(page, params, { why: true })`).
