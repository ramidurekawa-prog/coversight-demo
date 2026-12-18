# Mise: the restaurant's brain

Mise en place is how a kitchen gets everything in its place before service.
Mise does that for the whole restaurant: one understanding of the business that
every page, consultant and Sous answer reads from. It holds no data of its own;
everything comes from the derived room, the casebook and the room's saved
decisions.

**Mise is not a page.** It is a system built into the platform that is always
working: it runs in the background when data arrives and every night, and what
it knows travels with every decision the platform already shows.

## Always on (`server/ai/mise.ts` `thinkMise()`)

| When | Trigger |
| --- | --- |
| Every night, 4:30 am Pacific | the `mise` job (`vercel.json`) |
| New data or results | right after the `sync`, `links`, `proof` and `reverify` jobs |
| Someone saves or undoes an entry or import | `after()` in `/api/inputs` and `/api/inputs/:id/undo` |

Each pass re-reads every room. When a room's records changed it keeps the new
state (`snapshots` kind `mise.state`: what it knows, its gaps, the top things
that would teach it most, closed tests), tells the room's people what it
learned from each test that closed since the last pass (`mise.learned`, once
per test, never for a sample group), and with the AI engine on re-writes the
brain model's read. The first pass for a room only takes stock.

For a room on its own data, each pass also keeps Covercast's self-check in
`mise.state.covercast`, whenever a new night was scored (even when the facts
did not change): the last night scored (`through`), the kinds of night it
corrects (`drift`), how far the range is widened (`widen`) and its state, a
change of level (`regime`: shifted, since, size, relearning), how many days
were left out (`blocked`), a shadow ledger (the call in use beside the plain
one on real nights, with `ledgerVerdict()`; advisory, it never changes the
forecast) and a fixed set of past nights (`golden`) that every change is
re-scored on (a new set once fewer than 20 of them are still scored). It says
each change once: `mise.relearning` when the restaurant's covers moved to a new
level (dedupe per room and day it started), `mise.drift` when a kind of night
starts being corrected (dedupe per room, kind and month). Never for a sample
group.

## Where it shows up

- **Every page's agent strip**: under the move, one line from Mise: what went
  wrong last time something like it was tried, else the consultant's record.
- **The Pass (Sous)**: an open ticket carries Mise's brief (how, its record,
  last time, who does it at its level, how we'll know); tests being watched
  say how they are pointing; proven ones how they ended against the estimate
  and the lesson.
- **Sous answers**: "What do you know about us?" and "What would make you
  smarter?" (the Data Steward on Data pages asks it too).
- **Consultants (a Settings tab)**: the casebook, the brain model's read of each
  consultant, and when Mise last re-read the data.
- **How We Work** (Proof group): the plain explanation of Mise, Covercast,
  Sous and the consultants for owners, with what each never does and the fine
  print. It is the only place Mise is described; nothing about it sits on Proof.

## What it knows (`lib/ai/understanding.js`)

Five levels, each a list of things it knows (`text`, `source`, optional claim)
and things it doesn't know yet (`need`, `unlocks`, `fix`):

| Level | Reads from |
| --- | --- |
| Industry | wage rules for the room's state/city (`rulesFor`), the consultants' line checks, the benchmark network (honestly empty below its floor) |
| Group | the group's rooms, verified saving, what the casebook learned across rooms |
| Location | sales history, typical week, top earner, vendors, feeds |
| Management | the GM, who has led tests and how they ended, approvals made vs open, the notebook, suggestions set aside |
| Team | staff roles, hours, register patterns |

`smarter` ranks the data that would teach it most: stale feeds first, then the
line-check `needs`, grouped. `understandingFacts()` turns all of it into Sous
facts (`know:<level>`, `know:smarter`), each with `say`/`todo`.

## Every decision, before, during and after (`lib/ai/mise.js`)

- **Before** (`callBrief`): what, why, how (the consultant's own fix, or the
  draft/approval steps), what it should be worth with its claim, the
  consultant's aim (a corrected figure only with `MIN_RATE_N` measured
  results, otherwise words), what broke last time, who does it at the level
  granted (`levelFor`: every level still ends at a person), and how it will be
  measured (lever changes only).
- **During** (`duringRead`): a running test's interval so far, as pointing the
  right way, the wrong way, or not clear yet; or stopped for missing data.
- **After** (`afterRead`): each closed test against its estimate, and the
  lesson the consultant took from it.

## The brain model (`server/ai/mise.ts`)

`BRAIN_MODEL` in `server/ai/models.ts` (the `mise.read` job, `claude-fable-5-2`; `docs/AI_MODELS.md`) writes
a short read of each level and each consultant from the records only. Every
line must pass `numbersOk()` or it is dropped. Reads are cached in `snapshots`
(kind `mise`) by the records' hash, spend the `mise` daily allowance, and are
re-written by `thinkMise()` whenever the records change. With no key, the provider down, or the
allowance spent, the page stands on the built-in records.

## Rules

- Never a figure that isn't in the records. Potential stays potential until a
  test verifies it.
- It learns across a group's own rooms only. Other restaurants' data waits for
  the benchmark network floor (20 locations, 5 groups).
- Mise never acts. It never claims to beat a person or plain rules before
  `LIFT_RESULTS`.
- Bad days are left out before anything learns (`lib/data/day-quality.js`);
  a left-out day reads as missing, never as zero.
- Each brief carries what the brain learned, only when it has something: the
  person's usual edit and where the call would start (never a price), how big
  this kind of change has been (Modeled), the test that would measure it
  (alternating days by default where it can; a person starts it) and a second
  choice when one is offered (`lib/ai/learning.js` `briefLearning()`).

## Stress test

`node scripts/mise-stress.mjs [datasets] [seed] [out.json]` generates varied
restaurants from the sample and checks Mise's invariants on each (no crash,
deterministic, clean words, grounded figures, honest claims, records add up,
levels, breach drops, before/during/after read right), then simulates 1,000
consultants with a known true accuracy to check the learning converges. Run it
after changing anything in `lib/ai/`. First full run (Nov 25, 2026): 3,000
datasets, 3.2 million checks, 0 failures.
