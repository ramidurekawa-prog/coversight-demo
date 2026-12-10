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
| Results | `lib/ai/outcomes.js` | What a real group's closed tests showed per kind of move (held up, broke a guardrail, mean share of weekly sales), ranked before the learned ranking |
| Edits | `lib/ai/edits.js` | A person's changes to a call with a one-tap reason; after three one way, where the next call starts (never a price) |
| Effect sizes | `lib/ai/effects.js` | How much each kind of change moved weekly sales, per kind of place, pulled toward its parent; Modeled shares |
| Overlap | `lib/ai/overlap.js` | Tests that ran in the same weeks split the credit for learning; booked and billed figures never change |
| Tests that teach | `lib/ai/test-plan.js` | The test a move would get: an alternating-day test by default where the change allows it, else matched weeks |
| Second choice | `lib/ai/explore.js` | Now and then a close, safe alternative offered beside the lead; never reorders, never urgent, never a price |
| The learning join | `lib/ai/learning.js` | `outcomesFor()`, `exploreFor()`, `designsFor()`, `effectsFor()`, `briefLearning()`, `learningFacts()`: one place the browser and the server join the above |
| Day quality | `lib/data/day-quality.js` | Bad days (typo-looking, partial, after a stale feed, corrected and settling, marked closed with sales) left out before anything learns or scores |
| Detail rows | `lib/data/detail.js`, `server/brain-detail.ts` | The brain side of the stored rows (`std_*`, docs/STORAGE.md): hour and service actuals, scheduled vs worked, whether a staffing change happened, price moves, count gaps; read by Mise and Sous (below) |
| Forecast self-check | `lib/data/forecast/scorecard.js`, `miss-cost.js`, `calibration.js`, `regime.js`, `tune.js` | Every day-before call scored by kind of night and service, misses priced short vs idle, the 80% range checked and widened, a changed restaurant noticed |
| Model gates | `lib/ai/train/shadow.js`, `golden.js`, `honesty.js` | A candidate runs quietly beside the model in use, is re-scored on a fixed set, and is never served on Simulated evidence |

### The detailed rows

`server/brain-detail.ts` `loadDetail()` reads a real room's last 91 business days
of checks and shifts at their latest revision (one POS source and one schedule
source per day, the group's own rows only), its supplier invoice lines and
current count lines, through `lib/data/detail.js`. `detailFacts()` turns them
into Sous facts: `data:detail` (service-level detail on file), `labor:executed`
(each approved staffing change read against the stored clock-ins, evidence only:
a task's status still moves only in `verifyTasks`), `data:detail-checks` (days
the stored rows question: covers the POS could not give, a late correction, a
stored total that disagrees with the sales on file; reported, never left out of
the forecast) and, on Mise's nightly pass, `forecast:services` (Covercast's
day-before calls scored by lunch and dinner, Simulated, and staffing priced hour
by hour from the clock-ins, Observed), kept in `mise.state.detail` for Sous to
read. None of it changes a page figure, a forecast or a move order. A sample
group never reads storage, and a room with nothing stored gets no facts, so its
facts and hashes are byte-for-byte unchanged (`tests/brain-detail.test.ts`).

## Saved state (no migration)

All in the append-only `actions` table (`server/actions.ts` `ACTION_KEYS`):

| Key | Scope | Who may write | Value |
| --- | --- | --- | --- |
| `brain.signals` | room | anyone in the room | `[{ id, topic, kind, act, at }]`, newest first, at most 400 |
| `brain.format` | room | owner, admin, regional, GM (`policy.write`) | `{ format, at }`, `format` one of `record.js` `FORMATS` |
| `brain.switchback` | room | owner, admin, regional, GM | up to 6 of `{ id, lever, title?, start, weeks, openDays, seed, at, stoppedAt? }` |
| `brain.bonus` | group | owner | `{ pct (0 to 25), at }` |
| `brain.edits` | room | anyone in the room who writes its work | up to 200 of `{ id, topic, kind, field, from, to, reason, day?, at }`, newest first; no typed text |
| `brain.explore` | room | anyone in the room who writes its work | up to 200 of `{ id, alt, day, act: offered\|taken\|passed, at }`; ids and dates only |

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
carries the Causal claim and is shown at the cautious end. It bills (Ramidu,
2026-12-10): when a plan has finished, the nightly proof pass
(`server/proof.ts` `bookSwitchbacks`) closes it once as a test window with
method `switchback`, after the lever's guardrails and a carryover check, and
books the cautious end only if it verified. A plan is read only by the pace
and unit price the server froze on it when it was saved (`frozenRules`). Only levers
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

**Learning from results.** `brainRank(moves, d, { outcomes })` puts kinds of
move that held up in a real group's tests first and kinds that mostly did not
last, after the taps and before the learned ranking. It acts only from
`OUTCOME_MIN` (3) clear reads per kind. Only a real group's test windows count
(`orderMoves()` in `lib/ai/room-moves.js`, the one order the browser, Sous on
the server and `roomMoves()` share); a sample passes none, so its order is
byte-for-byte what it was. Nothing urgent ever moves.

**Overlap.** Tests that ran on the same days in one room split the credit for
those shared days only, for learning (in proportion to what each running that
day estimated). A test keeps full credit for the days it ran alone, and tests
never chain (A with B and B with C says nothing of A and C). Each test's result
is read against its own room's weekly sales. The casebook, billing, the
verified record and Proof keep exactly what was measured.

**Edits.** When a person picks another time than a staffing call suggested,
one optional tap says why (`EditReason` in `components/screens/staffing.jsx`)
and an `edited` tap is saved with it. After three edits one way (two thirds),
the next staffing call like it shows the time the person usually picks, with
one tap to use it (`startOption()`, `EditedStart` in staffing.jsx); nothing is
picked for them, and starts round to a quarter hour. Other fields (servers,
prep, par) are kept in mind and say so until a call carries that number;
never a price. "Just this once" teaches nothing. Edits stay in the room: never pooled,
never in a decision record.

**Effect sizes.** From measured results only (held up or reversed, never a
change the data says was not made), per lever, kind of move and kind of place,
each pulled toward its parent. On the server, other groups' already-shared
records join (`effectPool()` in `server/network-layer.ts`: never Simulated,
never the viewer's group, nothing below `NETWORK`; `K_ANON` per cell). They
are Modeled shares; only a cell from this group's own results becomes dollars.

**Tests that teach every week.** Each lever move's brief proposes the test
that would measure it: an alternating-day test (`brain.switchback` shape) by
default where the lever is kept by the day, else matched weeks. It is only
proposed: a person saves the plan on Proof, `guardSwitchback` still applies,
and it books only once it finishes verified (Causal).

**Second choice.** On about one day in ten per room (a hash of the room and
the day), once the room has 15 answered calls, the lead may carry a close,
safe alternative (same area or kind, a casebook lever, inside the fences, no
recent guardrail break, never urgent, never a price). The order never changes.
The offer is logged in `brain.explore` the first time the lead is shown (once
a day, so an unanswered offer is counted and not repeated inside the gap);
what the person does is logged with their own tap.

**Bad days first.** Covercast (`covercastRoom`) judges a room's own days
(`dayQuality`) and leaves the bad ones out of the forecast, the accuracy
report and the self-check before anything learns from them. Holidays and
days marked as events in the forecast signals are never called a typo (only
an extra-zero jump is). Sample days are never judged. After a clear change of
level, covers, sales, prep and the Service record all learn from the same
weeks; a note on Trends explains the change but never moves where the series
is cut (the browser reads no notes). The drift correction and the range
widening are measured on V1 and held off any other model, and the shadow
ledger and golden set score each night against the drift fit only on the
nights before it. Sous's Data Steward says which days were left out (`data:blocked`).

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

From the learning (`learningFacts()`, passed as `learning`): `learn:outcomes`,
`learn:edits`, `learn:overlap`, `learn:effects`, `learn:explore` and
`test:alternating`. From Covercast (`forecastFacts()`, read from `forecast`):
`forecast:scorecard`, `forecast:miss-cost`, `forecast:calibration`,
`forecast:regime` and `data:blocked`. Each is silent below its own floor; a
sample room gets only `test:alternating` (when a move on offer could be tested
on alternating days).

## Tests

`tests/brain.test.ts` (PGlite: the saved keys, the routes, Mise) and one file
per module: `signals`, `evidence`, `formats`, `ranker`, `switchback`,
`pos-canonical`, `shadow`, `training`, `verified-record`, `gm-bonus`,
`outcomes`, `edits`, `effects`, `overlap`, `test-plan`, `explore`,
`day-quality`, `detail`, `forecast-scorecard`, `miss-cost`,
`forecast-calibration`, `regime`, `forecast-tune`, `train-shadow`, `golden`,
`honesty`; the wiring in `tests/wire-learning.test.js`.

## On screen

The brain has no page of its own. Its pieces sit inside pages that exist
(`components/screens/brain-ui.jsx`):

- **Taps** are recorded by `useTap()` in `components/sous.jsx`: shown (the
  page strip and the Pass's Do now lane, once per call per day), opened (Why
  or a ticket), approved (the move taken up) and aside ("Not for us").
  `edited` is saved with the reason tap when a person picks another time than
  a staffing call suggested; drafts are still sent from the person's own mail app.
  A second choice's answer is saved in `brain.explore` by the same tap.
  Offers and answers are sent as lines (`lib/ai/lines.js`), like the taps: added to the log as stored, never refused as stale.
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
