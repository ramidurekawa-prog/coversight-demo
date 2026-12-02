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

`decisionRecords(d, book)` is the room's own full form (with titles).
`shareable(records)` is the only form that leaves a group: the fields above,
no title, name, room, person, dish or dollar figure, and never a record from a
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
