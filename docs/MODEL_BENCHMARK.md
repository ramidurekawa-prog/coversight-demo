# Network model benchmark (Simulated)

There are zero real restaurants in the network. Every number on this page is
measured on made-up restaurants and is **Simulated**. It is never shown to an
owner as a real result, and it says nothing about how any real restaurant
trades or decides.

The benchmark runs `trainStep` without the shadow and golden-set gates: those
switch on only for a real pool (`docs/NETWORK_LAYER.md` 6.5), so the decisions
below are unchanged. `lib/ai/train/honesty.js` `misspecification()` flags a
gain that shows on Simulated restaurants and not on real ones, and no model is
served on Simulated evidence alone.

## What it measures

`node scripts/network-benchmark.mjs` (plain node, from the repo root, under a
minute) scores every network model through the real training loop:

- **Network:** `tests/helpers/realistic-network.js`, a seeded generator of 80
  restaurants in 24 groups across the five formats in `lib/ai/formats.js`,
  five regions and the four size bands. Its header says, reality by reality,
  what it simulates and why (weekday shape by format and neighborhood type,
  seasons by region, trend and steps, holidays, market weather, events,
  closures and missing days, young rooms, sister restaurants that move
  together, and decision records whose answer depends on lever x format,
  estimate size, the group's habits and what worked before). It was written
  before any model was measured on it, and the generator was not changed to
  suit a model. The models were changed after reading it, though: see "What
  changed after Before" below for what that means for the ranking's result.
- **Pooled rows:** patterns are built by the app's own `buildPattern()` and
  pass `shareablePattern()`; records go through the app's own `shareable()`
  and pass the training loop's `recordOk()`. Every row is `simulated: true`.
- **Trainers:** `PRIOR_TRAINER` and `rankerTrainer({ kAnon: K_ANON, regionOf })`,
  the same pair `server/network-layer.ts` exports as `TRAINERS` (rebuilt from
  the same lib modules, since plain node cannot load that server file). The
  split, fit, score and promotion decision are `lib/ai/train` (`trainStep`,
  `evaluateCandidate`, `buildDataset`).
- **Held out:** whole groups, by the training loop's own split
  (`heldOutGroup`). Nothing a model is scored on was in its training groups.
- **Forecast prior:** for each young restaurant (6 to 12 weeks open) in a
  held-out group, as of the network's end date: the young-room gate
  (`pickPrior`) runs on the days up to then, and day-ahead covers are scored on
  the 28 days after it (normal days only, every column on the same days)
  against Covercast V1 and against the same weekday last week. "As served"
  uses the prior only when the training loop promoted it and the room's gate
  picked it, which is what production does. A prior is known on a day only
  when every pattern behind it ended in an earlier month (`knownAt`), so a
  prior fitted on patterns as of the end date is never known on a young
  room's history, and its gate cannot pick it. A second table therefore fits
  the prior on patterns built as of 2026-06-30, before any young room opened
  (each restaurant's own days up to then), and runs the gate and the
  forecasts with that one.
- **Ranking:** held-out AUC and top-1 hit rate (slates are one restaurant's
  calls in one month with both answers present) for the network ranking, the
  lever-and-kind rates (the training loop's baseline), and the rules order
  (the format's lead levers first, `rankByFormat`). The room ranker's own rule
  (`ruleScore`, a room's trust) has no meaning on pooled records, so it is not
  a column.
- **Noise control:** the same generator with `signal: 'none'` (each room has a
  steady week of its own, nothing shared with its cohort or group; every call
  is tested at the same odds). Any promotion there is a false promotion; it is
  run on at least 20 seeds.

`--write` puts the latest run between the markers below. The "Before" section
is the first run, on the models as they were when the benchmark was written,
kept verbatim.

## Before

Run on 2026-12-03 with `node scripts/network-benchmark.mjs --write` (defaults: 20 realistic seeds, 20 noise seeds, difficulty 1), on the models as they were (`prior-1`, `net-ranker-1`, `registry-1`). Kept verbatim; do not edit.

Simulated. Made-up restaurants only (tests/helpers/realistic-network.js): not a real result, never shown as one.

Network: 80 restaurants in 24 groups, difficulty 1. Realistic seeds 1 to 20; noise-control seeds 1 to 20. Held out: whole groups, by the training loop's own split.

### Forecast prior (restaurants like yours), young held-out restaurants

Day-ahead covers, normal days, the 28 days after the as-of date. WAPE = total miss / total actual, lower is better. All columns are on the same days.

| Network | Young rooms (held out) | With a prior cell | Days | Same weekday last week | V1 | Prior always | Prior when its gate picks it | As served (promoted and gated) | Gate picked the prior | Prior beat V1 (rooms) | Prior promoted |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Realistic | 87 | 62 | 2365 | 15.6% | 12.0% | 13.8% | 12.0% | 12.0% | 4 of 62 (6%) of rooms the gate could check | 16 of 62 (26%) | 1 of 20 (5%) |
| Noise control | 87 | 62 | 2352 | 15.7% | 12.3% | 13.2% | 12.3% | 12.3% | 1 of 62 (2%) of rooms the gate could check | 12 of 62 (19%) | 0 of 20 (0%) |

Training loop on the patterns (shape_mae, lower is better; candidate fitted on the training groups, scored on held-out groups):

| Network | Mean candidate shape_mae | Mean baseline ("all") | Held out restaurants (mean) | Decisions |
|---|---|---|---|---|
| Realistic | 0.150 | 0.145 | 18.700 | keep 19, promote 1 |
| Noise control | 0.173 | 0.148 | 18.700 | keep 20 |

### Network ranking, held-out groups

AUC: how well each order separates calls that went to a test from calls set aside (0.5 is a coin). Top-1: share of slates (one restaurant, one month, both answers present) whose top call was tested. Means over seeds.

| Network | Held-out calls (mean) | AUC model | AUC lever rates | AUC rules order | Top-1 model | Top-1 lever rates | Top-1 rules order | Top-1 random | Promoted |
|---|---|---|---|---|---|---|---|---|---|
| Realistic | 372.700 | 0.591 | 0.594 | 0.542 | 59.5% | 59.4% | 54.8% | 49.2% | 0 of 20 (0%) |
| Noise control | 420.600 | 0.507 | 0.506 | 0.498 | 47.3% | 48.2% | 46.3% | 46.5% | 0 of 20 (0%) (false promotions) |

Per seed (ranker: model AUC / lever-rate AUC as the training loop scored them, and its decision; prior: its decision):

| Seed | Ranker realistic | Ranker noise | Prior realistic | Prior noise |
|---|---|---|---|---|
| 1 | 0.545 / 0.598 keep | 0.466 / 0.468 keep | 0.141 / 0.120 keep | 0.148 / 0.131 keep |
| 2 | 0.599 / 0.581 keep | 0.513 / 0.534 keep | 0.178 / 0.134 keep | 0.186 / 0.141 keep |
| 3 | 0.621 / 0.586 keep | 0.476 / 0.467 keep | 0.152 / 0.125 keep | 0.205 / 0.142 keep |
| 4 | 0.628 / 0.638 keep | 0.499 / 0.463 keep | 0.145 / 0.139 keep | 0.190 / 0.140 keep |
| 5 | 0.614 / 0.624 keep | 0.499 / 0.491 keep | 0.165 / 0.133 keep | 0.188 / 0.167 keep |
| 6 | 0.608 / 0.626 keep | 0.508 / 0.490 keep | 0.153 / 0.154 keep | 0.196 / 0.174 keep |
| 7 | 0.692 / 0.623 keep | 0.504 / 0.476 keep | 0.174 / 0.126 keep | 0.148 / 0.119 keep |
| 8 | 0.634 / 0.634 keep | 0.536 / 0.519 keep | 0.160 / 0.130 keep | 0.158 / 0.134 keep |
| 9 | 0.527 / 0.577 keep | 0.561 / 0.520 keep | 0.093 / 0.123 keep | 0.144 / 0.136 keep |
| 10 | 0.576 / 0.616 keep | 0.541 / 0.564 keep | 0.152 / 0.170 keep | 0.167 / 0.148 keep |
| 11 | 0.643 / 0.628 keep | 0.513 / 0.511 keep | 0.215 / 0.216 keep | 0.243 / 0.203 keep |
| 12 | 0.561 / 0.550 keep | 0.518 / 0.523 keep | 0.095 / 0.110 keep | 0.168 / 0.160 keep |
| 13 | 0.588 / 0.637 keep | 0.487 / 0.485 keep | 0.128 / 0.168 keep | 0.181 / 0.153 keep |
| 14 | 0.548 / 0.584 keep | 0.488 / 0.477 keep | 0.137 / 0.138 keep | 0.156 / 0.135 keep |
| 15 | 0.609 / 0.586 keep | 0.527 / 0.518 keep | 0.178 / 0.157 keep | 0.187 / 0.159 keep |
| 16 | 0.555 / 0.621 keep | 0.553 / 0.601 keep | 0.120 / 0.132 keep | 0.137 / 0.128 keep |
| 17 | 0.622 / 0.577 keep | 0.487 / 0.536 keep | 0.155 / 0.126 keep | 0.189 / 0.172 keep |
| 18 | 0.604 / 0.545 keep | 0.477 / 0.481 keep | 0.152 / 0.167 keep | 0.165 / 0.140 keep |
| 19 | 0.597 / 0.594 keep | 0.476 / 0.503 keep | 0.197 / 0.163 keep | 0.149 / 0.139 keep |
| 20 | 0.456 / 0.459 keep | 0.507 / 0.495 keep | 0.109 / 0.167 promote | 0.158 / 0.148 keep |

Keep reasons seen: "It did not beat lever rates by enough on restaurants it never saw."; "It beat lever rates overall, but not at enough of the groups it never saw to rule out luck."; "It was checked on 12 restaurants from 2 groups it never saw. It needs 10 from 3."; "It did not beat all by enough on restaurants it never saw."; "It beat all overall, but not at enough of the groups it never saw to rule out luck."; "It could only be checked on 6 restaurants from 3 groups it never saw. It needs 10 from 3."; "It could only be checked on 9 restaurants from 3 groups it never saw. It needs 10 from 3."

What these Before numbers say, in plain words (Simulated):

- Young rooms: Covercast V1 beat the same-weekday-last-week rule. Using the prior on every day was worse than V1. The young-room gate kept V1 for almost every room, so what is served equals V1.
- The prior's training loop promoted once in 20 realistic seeds and never on noise. On average its cohort shape was not better than one shape for all restaurants on held-out groups (neighborhood type and group habits are not in the cohort key).
- The network ranking did no better than the lever-and-kind rates on held-out groups (AUC and top-1 about level), both beat the rules order and a coin, and it was never promoted. On the noise control everything sat at a coin and nothing was promoted.


## Latest run

<!-- benchmark:start -->
Simulated. Made-up restaurants only (tests/helpers/realistic-network.js): not a real result, never shown as one.

Network: 80 restaurants in 24 groups, difficulty 1. Realistic seeds 1 to 20; noise-control seeds 1 to 20. Held out: whole groups, by the training loop's own split.

### Forecast prior (restaurants like yours), young held-out restaurants

Day-ahead covers, normal days, the 28 days after the as-of date. WAPE = total miss / total actual, lower is better. All columns are on the same days.

| Network | Young rooms (held out) | With a prior cell | Days | Same weekday last week | V1 | Prior always | Prior when its gate picks it | As served (promoted and gated) | Gate picked the prior | Prior beat V1 (rooms) | Prior promoted |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Realistic | 87 | 62 | 2365 | 15.6% | 12.0% | 11.9% | 12.0% | 12.0% | 0 of 62 (0%) of rooms the gate could check | 42 of 62 (68%) | 2 of 20 (10%) |
| Noise control | 87 | 62 | 2352 | 15.7% | 12.3% | 12.1% | 12.3% | 12.3% | 0 of 62 (0%) of rooms the gate could check | 37 of 62 (60%) | 0 of 20 (0%) |

Without lookahead: the prior fitted on patterns as of 2026-06-30, before any young room opened (so it is known on every day the gate checks), through the same training loop. Same rooms and days as above.

| Network | With a prior cell | Days | V1 | Prior always | Prior when its gate picks it | As served (promoted and gated) | Gate picked the prior | Prior beat V1 (rooms) | Prior promoted (pool as of then) |
|---|---|---|---|---|---|---|---|---|---|
| Realistic | 59 | 2365 | 12.0% | 11.9% | 12.0% | 12.0% | 9 of 59 (15%) of rooms the gate could check | 37 of 59 (63%) | 2 of 20 (10%) |
| Noise control | 59 | 2352 | 12.3% | 12.1% | 12.3% | 12.3% | 7 of 59 (12%) of rooms the gate could check | 32 of 59 (54%) | 0 of 20 (0%) |

Training loop on the patterns (shape_mae, lower is better; candidate fitted on the training groups, scored on held-out groups):

| Network | Mean candidate shape_mae | Mean baseline ("all") | Held out restaurants (mean) | Decisions |
|---|---|---|---|---|
| Realistic | 0.142 | 0.145 | 18.700 | keep 18, promote 2 |
| Noise control | 0.162 | 0.148 | 18.700 | keep 20 |

### Network ranking, held-out groups

AUC: how well each order separates calls that went to a test from calls set aside (0.5 is a coin). Top-1: share of slates (one restaurant, one month, both answers present) whose top call was tested. Means over seeds.

| Network | Held-out calls (mean) | AUC model | AUC lever rates | AUC rules order | Top-1 model | Top-1 lever rates | Top-1 rules order | Top-1 random | Promoted |
|---|---|---|---|---|---|---|---|---|---|
| Realistic | 372.700 | 0.613 | 0.594 | 0.542 | 61.8% | 59.4% | 54.8% | 49.2% | 0 of 20 (0%) |
| Noise control | 420.600 | 0.494 | 0.506 | 0.498 | 46.4% | 48.2% | 46.3% | 46.5% | 0 of 20 (0%) (false promotions) |

Per seed (ranker: model AUC / lever-rate AUC as the training loop scored them, and its decision; prior: its decision):

| Seed | Ranker realistic | Ranker noise | Prior realistic | Prior noise |
|---|---|---|---|---|
| 1 | 0.601 / 0.598 keep | 0.477 / 0.468 keep | 0.116 / 0.120 keep | 0.142 / 0.131 keep |
| 2 | 0.603 / 0.581 keep | 0.524 / 0.534 keep | 0.150 / 0.134 keep | 0.151 / 0.141 keep |
| 3 | 0.637 / 0.586 keep | 0.467 / 0.467 keep | 0.146 / 0.125 keep | 0.188 / 0.142 keep |
| 4 | 0.684 / 0.638 keep | 0.470 / 0.463 keep | 0.113 / 0.139 keep | 0.159 / 0.140 keep |
| 5 | 0.648 / 0.624 keep | 0.494 / 0.491 keep | 0.165 / 0.133 keep | 0.188 / 0.167 keep |
| 6 | 0.624 / 0.626 keep | 0.515 / 0.490 keep | 0.153 / 0.154 keep | 0.196 / 0.174 keep |
| 7 | 0.652 / 0.623 keep | 0.478 / 0.476 keep | 0.147 / 0.126 keep | 0.129 / 0.119 keep |
| 8 | 0.657 / 0.634 keep | 0.481 / 0.519 keep | 0.165 / 0.130 keep | 0.141 / 0.134 keep |
| 9 | 0.548 / 0.577 keep | 0.546 / 0.520 keep | 0.097 / 0.123 keep | 0.144 / 0.136 keep |
| 10 | 0.659 / 0.616 keep | 0.539 / 0.564 keep | 0.150 / 0.170 keep | 0.155 / 0.148 keep |
| 11 | 0.667 / 0.628 keep | 0.479 / 0.511 keep | 0.222 / 0.216 keep | 0.238 / 0.203 keep |
| 12 | 0.561 / 0.550 keep | 0.517 / 0.523 keep | 0.093 / 0.110 keep | 0.168 / 0.160 keep |
| 13 | 0.608 / 0.637 keep | 0.473 / 0.485 keep | 0.115 / 0.168 promote | 0.157 / 0.153 keep |
| 14 | 0.590 / 0.584 keep | 0.453 / 0.477 keep | 0.137 / 0.138 keep | 0.140 / 0.135 keep |
| 15 | 0.628 / 0.586 keep | 0.438 / 0.518 keep | 0.177 / 0.157 keep | 0.173 / 0.159 keep |
| 16 | 0.587 / 0.621 keep | 0.543 / 0.601 keep | 0.105 / 0.132 keep | 0.134 / 0.128 keep |
| 17 | 0.584 / 0.577 keep | 0.514 / 0.536 keep | 0.153 / 0.126 keep | 0.183 / 0.172 keep |
| 18 | 0.562 / 0.545 keep | 0.489 / 0.481 keep | 0.125 / 0.167 keep | 0.155 / 0.140 keep |
| 19 | 0.632 / 0.594 keep | 0.493 / 0.503 keep | 0.196 / 0.163 keep | 0.149 / 0.139 keep |
| 20 | 0.517 / 0.459 keep | 0.491 / 0.495 keep | 0.107 / 0.167 promote | 0.150 / 0.148 keep |

Keep reasons seen: "It did not beat lever rates by enough on restaurants it never saw."; "It beat lever rates overall, but not at enough of the groups it never saw to rule out luck."; "It was checked on 12 restaurants from 2 groups it never saw. It needs 10 from 3."; "It did not beat all by enough on restaurants it never saw."; "It beat all overall, but not at enough of the groups it never saw to rule out luck."; "It could only be checked on 6 restaurants from 3 groups it never saw. It needs 10 from 3."; "It could only be checked on 9 restaurants from 3 groups it never saw. It needs 10 from 3."
<!-- benchmark:end -->

## What changed after Before

Simulated, all of it. The models changed this round: the network ranking is
now `net-ranker-2` (a shrunk rate table: how often calls went to a test by
lever and kind and by lever and format, each pulled toward its parent rate),
and the prior now weighs the room's own weekdays more (`PRIOR_STRENGTH` 0.25),
sets its level by a smoothed average over 56 days, and no longer uses the
season. The promotion gate also changed: an AUC is now measured against the
stronger of the baseline and a coin (0.5), so a baseline below a coin no
longer makes the bar easy.

What the latest run says, read plainly:

- **The ranking orders held-out calls a little better than the lever rates**
  (AUC 0.613 against 0.594, top-1 61.8% against 59.4%) and sits at a coin on
  the noise control (0.494). It was promoted on **0 of 20** realistic seeds.
  An earlier run of this round promoted it once (seed 20: 0.517 against a
  lever-rate baseline of 0.459). That model was no better than a coin on
  those calls; it got through only because 0.459 x 1.05 is below 0.5. The
  gate fix keeps it out. That promotion is not progress and is not cited.
- **The ranking's gain is partly built in.** The generator decides whether a
  call goes to a test from, among other terms, a lever x format table plus a
  pull by kind (tests/helpers/realistic-network.js, the test-propensity
  step). `net-ranker-2` was designed after reading that, and its form (lever
  x kind plus lever x format on the log-odds scale) is the learnable part of
  exactly that formula. No leakage was found (fit, shrinkage and the per-cell
  floor use training groups only; no estimate, size, outcome or execution
  field is a feature). But the gain shows the model recovers the simulator's
  lever x format effect. It is not evidence of how it would do on real
  restaurants, where how much a lever matters may depend on region,
  neighborhood or kind in ways this generator does not have. No run here
  checks the model against a generator built differently.
- **The prior's small gain over V1 is not from the network.** Using the prior
  on every day beat V1 by about the same amount on the realistic network
  (11.9% against 12.0%, better in 42 of 62 rooms) and on the noise control,
  where cohorts share nothing (12.1% against 12.3%, 37 of 62). So that gain
  comes from the new level (the room's own smoothed average), not from the
  pooled weekday shape. It is not a network win. On the noise control the
  pooled shape is still worse than one shape for all (0.162 against 0.148).
- **What is served did not change.** With the prior fitted as of the end
  date, the gate picks it for no room (it is never known on their days), so
  as served equals V1. With the lookahead-free prior (patterns as of
  2026-06-30) the gate picked it for 9 of 59 rooms on the realistic network
  and 7 of 59 on the noise control, and as served still rounds to V1 (12.0%
  and 12.3%). The prior was promoted on 2 of 20 realistic seeds either way,
  and never on noise.
- **In production the prior is not served yet.** `priorFor()` refits from the
  current month's pool, which is never known on a young room's days, so every
  young room keeps V1. Serving it needs a prior kept from an earlier month:
  stored state, an open design decision (docs/NETWORK_LAYER.md 4.1).

Tried this round and dropped (from the ranking's own notes, Simulated): a
penalized logistic regression with lever x format, lever x size and kind x
format interactions (penalty chosen on an inner split of the training groups)
won less than the rate table; a calibration step cannot change an order and
lost on its own folds; an estimate-size feature gives the label away in the
pooled form (only a tested call carries an estimate) and is out for good.
