# Restaurants like yours: the decision record and the shared playbook

Every call Coversight makes becomes one standard **decision record**. Groups
whose owner says yes share those records, with nothing that names them, so
each new restaurant makes the advice smarter for the ones like it. This is the
moat: the record exists only where the loop runs (call, approve, test,
result), so a POS or scheduler that only sees sales can't build it.

## The record (`lib/ai/record.js`, pure)

| Field | What it holds |
| --- | --- |
| `lever`, `kind` | The lever and a standard move kind (`cut`, `add`, `move`, `par`, `price`, `policy`, `other`), read from the call's title |
| `situation` | `industry` (`restaurant`), `format` (profile `format`, default `full_service`; also `bar`, `quick_service`, `pizza`, `cafe`), a wide yearly sales band, the state |
| `month`, `done`, `ending` | When, whether it was tested or set aside, how it ended (casebook endings, `open` while running) |
| `est`, `measured` | Estimate and result as a **share of weekly sales**, never dollars |
| `design`, `heldWeeks` | Matched comparison or before/after only, and how long it held |
| `exec` | Whether the change was really made, as one standard word from `lib/ai/evidence.js`: `confirmed` (the data shows it), `not_seen`, `contradicted`, `waiting`, or `unknown` (no data can show it, or nothing ties the call to an approved task). A record written before the field existed has none and is read as `unknown` (`execState()`), so `RECORD_VERSION` stays `record-1`. |

`decisionRecords(d, book, { tasks })` is the room's own full form (with
titles); `tasks` are the room's approved changes, read only to fill `exec`.
`shareable(records)` is the only form that leaves a group: the fields above
(`SHARED_FIELDS`; `exec` only as one of `EXEC_STATES`), no title, name, room,
person, dish or dollar figure, and never a record from a
price-setting lever (`PRIVATE_LEVERS`: Menu, Channels). Pooling what
competitors charge to suggest prices is the kind of information sharing
antitrust law forbids; those levers stay in-house until a lawyer signs off.

## The pool (`server/network.ts`)

- `network.share` (group key, owner only) holds the owner's choice. Off until set.
- Mise's pass (`thinkMise`) keeps each room's shareable records in `snapshots`
  (kind `network.records`) while the choice is yes, and removes them otherwise.
  A no (`saveAction`) takes the group out at once (`withdraw`). No migration.
- Sample groups never join, whatever they choose.
- `loadPool()` reads only real groups whose latest choice is yes.
- `GET /api/network?room=` returns `{ sharing, playbook }` for a room.

## The playbook (`lib/ai/network.js`, pure)

`playbook(pool, situation, { group })` finds restaurants like the room in
view (same industry and format, sizes at most one band apart; the same state
scores higher) in other groups, and gives per lever: restaurants, tests,
clear reads, held, broke a guardrail, open, the kinds of move, and the
typical held result as a share of sales.

Honesty rules:

- Nothing shows until the whole pool holds `NETWORK` (20 restaurants from 5 groups).
- A lever needs `MIN_LOCATIONS` (3) similar restaurants, so no entry points at one place.
- Counts before rates: `typical` shows only with `MIN_RATE_N` (5) clear reads.
- Tested, not confirmed: a result whose change is still `waiting`, is
  `not_seen` in the data or is `contradicted` by it (`notMade()`) counts in
  `tested` and `unconfirmed`, never in `held` or `typical`. `unknown` is not a
  no: most changes are made by hand and leave nothing to check. `confirmed`
  says how many held results the data itself shows were made.
- Results elsewhere are never turned into this room's dollars, never added to
  anything and never count as saved. They say what happened there.

It reaches people through the casebook (`casebook(d, { playbook })` gives each
consultant `network`), so it shows as "Restaurants like yours" on every move's
Mise brief (`callBrief().elsewhere`), as Sous facts (`playbookFacts()`), and on
How We Work, where the owner says yes or no.

## Beyond restaurants

The record has an `industry` field and the playbook only compares within one
industry, so the core can serve any business with daily, repeated operating
decisions later. Sell only to restaurants until the playbook is proven.

## The network layer (patterns, benchmarks, models)

The full contract is `docs/NETWORK_LAYER.md`. In short:

- **Patterns** (`lib/ai/patterns.js`, pure). One pattern per room, rebuilt by
  Mise's nightly pass over the room's recent history: busy days, busy hours,
  seasons, lunch and dinner, food and drink, labor and comps, each as a share
  or an index of the room's own average, with a coarse cohort (kind of place,
  US region, sales band). `shareablePattern()` is the strict allow-list: it
  rejects, never trims. Stored as snapshot kind `network.patterns`, one row per
  room, only while the group pools.
- **The store** (`server/network-layer.ts`). `NetworkStore` is the one
  interface over the pooled kinds (`network.records`, `network.patterns`,
  `network.models`) and the per-group `network.industry` kind.
  `pooling(orgId)` is the only consent check (a real group whose owner's latest
  `network.share` is yes). Only a room's own data pools (`ownsData()`: Toast
  or entered by hand, never a room made from the template that still holds the
  sample's figures). A person who owns several groups counts once, through
  their oldest group (`onePerOwner()`), so making groups adds nothing to the
  floors. A no removes every pooled kind at once (`withdraw()`, every group's
  model copy included); reads re-check the latest choice even from the cache,
  so a no saved on another server counts at once. Industry data stays.
  `memoryStore()` holds the same rules (one group per owner aside) for tests
  and the browser preview.
- **Benchmarks** (`lib/ai/benchmarks.js`, pure, `GET /api/network/benchmarks`).
  Where a room sits among restaurants like it in other groups, as a fifth.
  Never another restaurant's value, a cut point or a dollar. Off below
  `NETWORK` (20 restaurants, 5 groups) and below `BENCH_MIN` (10, 3) in the
  cell; the viewer's own group never counts.
- **Models** (`lib/data/forecast/network-prior.js`, `lib/ai/network-ranker.js`).
  A forecast prior for young rooms and a ranking of suggestions, trained by the
  `train` job (`lib/ai/train/`) only on what real groups share. A model is
  promoted only when it beats a plain baseline on restaurants it never saw;
  for a viewer it is refitted on other groups only, with the promoted trainer's
  own fit (the procedure that was scored), so the stored params are never what
  a viewer gets. A rollback therefore turns the refit off until a later
  promote (`servable()`). Every server caller of `roomMoves()` / `brainRank()`
  (Sous's context and nightly watch, Mise's pass) passes the promoted network
  ranking for a real group; the per-room gate decides use. The browser preview
  passes none. With no promoted model, the forecast and the order of moves are
  exactly what they were.
- **What Sous and Mise say** (`server/network-layer.ts` `networkContext()`,
  `lib/ai/sous.js` `networkFacts()`). For a real group the server hands Sous
  and Mise `{ sharing, pattern, benchmarks, prior, ranker, industry }`; a
  sample group gets nothing. Each part is silent below its floor: the pattern
  until it is built (and only while the group shares), benchmarks only rows
  with a band, the forecast head start only while the prior is on, the ranking
  only once the room has enough answered calls for its gate, a wage only when
  one is on file, and what outside data is missing only once some is on file.
  So a group with an empty network reads exactly as before.
- **Industry data** (`lib/data/industry/`, `server/industry-feeds.ts`,
  `GET /api/network/industry`). Public data per group, never pooled: a feed
  with `BLS_API_KEY` or `FRED_API_KEY`, else what was entered by hand under
  `industry.entries`. Once some is on file, Sous says what is missing.
  A room's own invoice lines (entered, never the sample's) are mapped to the
  food categories by their words (`invoiceCategory()`; alcohol and packaging
  stay unmapped, nothing is guessed). Each category's supplier change is the
  model's own price leg over what the same quantities cost before
  (`supplierRises()`, exactly a line's `pct` for one line), and Sous says it
  next to the index only when a fresh index point exists for both months that
  hold the middle of the two invoice periods (`invoiceMonths()`).

Status today: zero real restaurants. Everything computed on the synthetic
network (`tests/helpers/synthetic-network.js`) is Simulated and is never
shown as a real result; routes refuse it.
