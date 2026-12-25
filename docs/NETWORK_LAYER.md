# The network layer: contract for every builder

The founder's goal: every POS, plus industry-wide data, used anonymously to
make each model, the platform and each restaurant better. This document is the
contract the six steps build to. It names every module, export, data shape,
threshold and test. Builders 1 to 5 work in parallel and never see each
other's code; the wiring step connects them. **Where this doc and the code
disagree, stop and report it; do not guess.**

Read first: `docs/NETWORK.md` (decision records and the playbook),
`docs/BRAIN.md` (ranker gate, training export), `lib/data/pos/canonical.js`
(the canonical day), `lib/data/forecast/select.js` (how a model earns use).

Status today: there are **zero real restaurants** in the network. Every number
this layer produces in tests, scripts or the sample is **Simulated** and is
never shown as a real result. Sample groups never pool, never read the pool,
and keep every pinned figure.

---

## 0. Rules every step follows

1. **Pure where it says pure.** `lib/**` modules in this layer import no
   server code, do no I/O, read no clock (`today`/`now` are parameters) and use
   no `Math.random`. Deterministic for the same input.
2. **Nothing typed from memory.** No pay rate, wage rule, price index value,
   holiday multiplier or vendor series value appears in code. Industry values
   come from a feed (env key) or a manual entry; with neither, the consumer
   says what is missing.
3. **Figures come from `lib/data/model.js`.** Patterns read the derived room
   `d` for money-based shares and the Covercast series (the one series shape
   from `lib/data/forecast/series.js`) for covers and hours. A canonical POS
   day reaches a pattern only through `toExportRows()` then
   `seriesFromOrders()`, the same reader every lane uses.
4. **Every feed has a manual path and works with no keys.**
5. **No migration.** New stored state goes in `snapshots` (new kinds) or
   `actions` keys, behind the store interface in section 7.
6. **Owner-facing copy:** plain words, US spelling (Labor, Modeled), no
   em-dashes, short sentences. Benchmarks and industry facts carry no dollar
   of the room; anything that does carries a claim strength.
7. **Stay in your files** (section 10). Need something elsewhere? Report it in
   your result; do not edit it.
8. **Run only your own tests:**
   `./node_modules/.bin/vitest run <your test files> --testTimeout=60000`, and
   `./node_modules/.bin/tsc --noEmit` when you touch TypeScript. No git.

---

## 1. Shared vocabulary (defined once, used by everyone)

These are defined in the module named and **copied by value nowhere else**.
A builder who needs one before its owner has shipped it takes it as a
parameter with the documented default and the wiring step adds a test that the
defaults equal the owner's constants (`tests/network-layer.test.ts`).

| Name | Value | Owner module |
| --- | --- | --- |
| `NETWORK` | `{ locations: 20, groups: 5 }` (pool-wide floor; both required) | `lib/ai/casebook.js` (exists) |
| `MIN_LOCATIONS` | `3` (per playbook lever, never below 3) | `lib/ai/network.js` (exists) |
| `FORMATS`, `SIZE_BANDS`, `situationOf`, `PRIVATE_LEVERS` | as in code | `lib/ai/record.js` (exists) |
| `PATTERN_VERSION` | `'pattern-1'` | `lib/ai/patterns.js` |
| `REGIONS` | `['west','midwest','south','northeast','unknown']` | `lib/ai/patterns.js` |
| `K_ANON` | `{ restaurants: 5, groups: 3 }` (smallest cell any aggregate is built from) | `lib/ai/patterns.js` |
| `BENCH_MIN` | `{ restaurants: 10, groups: 3 }` (smallest cell a benchmark is shown from) | `lib/ai/benchmarks.js` |
| `PRIOR_VERSION` | `'prior-1'` | `lib/data/forecast/network-prior.js` |
| `NET_RANKER_VERSION` | `'net-ranker-2'` (a shrunk rate table; `'net-ranker-1'` models are refused) | `lib/ai/network-ranker.js` |
| `REGISTRY_VERSION` | `'registry-1'` | `lib/ai/train/registry.js` |
| `INDUSTRY_VERSION` | `'industry-1'` | `lib/data/industry/series.js` |

### Cohort key

```
cohort = { format, region, size, key }
  format: one of Object.keys(FORMATS)                (record.js)
  region: one of REGIONS                              (state -> US Census region)
  size:   SIZE_BANDS id ('s1'..'s4') or null          (record.js, from situationOf(d).size)
  key:    `${format}|${region}|${size ?? 'na'}`       (exact string; everyone may compute it)
```

`STATE_REGION` (in `patterns.js`) maps 2-letter state codes and DC to the four
US Census Bureau regions, with the Census page cited in a comment. Any state not
in the table, or no state, is `'unknown'`. It is geography, not an industry
figure.

**Cohort ladder** (`COHORT_LADDER` in `patterns.js`), tried in order; the first
level whose cell meets the minimum (K_ANON to build, BENCH_MIN to show) is
used, and the level is reported:

```
0 'cell'         same format, region and size
1 'format_size'  same format and size
2 'format'       same format only (never coarser: a cafe is never compared with a bar)
```

### Pool rows (what the store hands to pure code)

```
PoolRecords = { group: string, location: string, situation, records: shareable()[] }  // exists: loadPool()
PoolPattern = { group: string, location: string, pattern: PatternRecord, simulated?: true }
```

`group` and `location` are opaque (`orgId`, `${orgId}:${roomId}`); they are
used only to count distinct restaurants and groups and to drop the viewer's own
group. **No pure function in this layer may return them.** `simulated: true`
exists only on rows made by `tests/helpers/synthetic-network.js`; any result
built from a simulated row carries `simulated: true`, and a route or screen that
receives one says "Simulated" or refuses it.

### Sous fact shape (for every `*Facts()` function in this layer)

```
Fact = { id: string, topic: string, label: string, go: string, text: string,
         say: string, todo: string, claim?: 'Estimated'|'Modeled'|'Causal'|'Bookable'|'Observed',
         also?: string[] }
```
`say` is one or two short spoken sentences, `todo` the one thing to do (may be
`''`). Every figure in `text`/`say` must be a figure the fact itself states, so
`numbersOk()` passes. No dollar of another restaurant, ever.

---

## 2. POS adapters (builder `pos`)

Goal: any POS lands in the existing canonical day (`pos-1`), so every lane ends
in the same reader. Adapters are pure JS: no network, no server imports, no
credentials. **Each file's header comment says it was written from the vendor's
documented export or API field names, cites the doc page(s), and states it has
not been run against a live account.**

### 2.1 Files

`lib/data/pos/{clover,lightspeed,revel,spoton,generic}.js`, registry
`lib/data/pos/index.js`, test `tests/pos-adapters.test.js`, optional fixtures
`tests/helpers/pos-fixtures.js` (labeled TEST FIXTURE, made-up restaurant).
Also two one-line edits the builder owns: `POS_SOURCES` in
`lib/data/pos/canonical.js` becomes
`['toast','square','clover','lightspeed','revel','spoton','generic']`, and the
broken-source example in `tests/pos-canonical.test.js` changes from `'clover'`
to a source that is still invalid (`'nope'`). No other change to canonical.js.

### 2.2 Adapter exports

```
fromClover({ orders, payments, employees?, shifts?, categories?, date?, tz? })     -> CanonicalDay
fromLightspeed({ receipts|sales, payments?, staff?, shifts?, date?, tz? })        -> CanonicalDay
fromRevel({ orders, items?, payments?, employees?, timesheets?, date?, tz? })      -> CanonicalDay
fromSpotOn({ orders|checks, payments?, employees?, timecards?, date?, tz? })       -> CanonicalDay
```
The exact input field names come from each vendor's docs and are listed in the
header comment. Every adapter follows `square.js`:

- Output passes `validateDay()`: `{ version:'pos-1', date, source:'<id>', tz,
  orders, labor, people, gaps }`. Date: caller `date`, else the POS business
  date, else the first local stamp (`localStamp`).
- Money: if the API gives integer minor units (Clover: cents), sum in minor
  units and divide once; decimal strings are parsed once per field. `net` =
  after discounts, before tax and tips.
- Unknown is `null`, never `0`, with the matching gap: `guests` (no cover
  count on a live order), `overtime` (no regular/overtime split), `comps`
  (comps arrive as discounts), `tables`, `voids` (post-send voids not
  recorded). Never invent an overtime split, a pay rate or a cover count.
- People: orders and clock-ins carry opaque refs only (no whitespace, no `@`);
  names only in `day.people`. `withoutPeople(day)` JSON holds no fixture name.
- Channel: `channelFromLabel()` or the POS's fulfilment type; `diningOption`
  keeps the POS's own label when it names an app (DoorDash, Uber Eats), else
  `CHANNEL_LABEL[channel]`. (Known reader gap: `toast.js channelOf('Delivery')`
  reads dine-in. Do not work around it in an adapter; see open questions.)
- Voided order: sales fields 0, gross counted in `voids`, items `voided:true`.

### 2.3 `generic.js` (any CSV, by column sniffing)

```
GENERIC_FIELDS = { orders: [...], items: [...], shifts: [...], days: [...] }   // canonical field -> header synonyms (lower-cased)
sniffColumns(headers: string[]) -> {
  kind: 'orders'|'items'|'shifts'|'days'|null,
  map: { [canonicalField]: header },        // only fields it is sure of
  unmapped: string[],                       // headers it could not place
  missing: string[],                        // required fields with no header
  sure: boolean                             // every required field mapped, no header mapped twice
}
fromGeneric(tables: { name: string, headers: string[], rows: string[][] }[], { date?, tz?, maps? }) -> {
  days: CanonicalDay[],                     // one per business date found in order-level tables; source 'generic'
  manualDays: { date, covers|null, net|null, laborHours|null, laborCost|null }[],  // from day-level tables
  report: { tables: [{ name, kind, map, unmapped, missing }], gaps: string[], cannot: string[] }
}
```
- Order-level tables (orders, optional items, optional shifts) become canonical
  days. A day-level table (one row per date) is **not** turned into fake
  orders: it comes back as `manualDays` for the existing manual-days path.
- `report.cannot` lists, in plain words, what it could not map ("No guest
  count column, so covers cannot be read"). Nothing unmapped is dropped
  silently.
- Required: orders need an id, a time, and a net or total column; shifts need
  a person ref, in/out or hours. Money columns accept `$1,234.50`, `(12.00)`
  (negative) and blank (null, with gap).

### 2.4 Registry `index.js`

```
POS_ADAPTERS: { [id]: { id, label: string, adapt: (input, opts) => CanonicalDay, detect: (input) => number /* 0..1 */ } }
  ids: toast, square, clover, lightspeed, revel, spoton, generic (toast/square wrap the existing modules)
detectPos(input: object | { headers: string[] }) -> { id: string|null, confidence: 'sure'|'likely'|null, why: string }
adaptDay(id, input, opts?) -> { ok: boolean, day: CanonicalDay|null, errors: string[], gaps: string[], allowed: ReturnType<figuresAllowed> }
```
`detectPos` reads only the shape (key names, header fingerprints). `sure` at
>= 0.9, `likely` at >= 0.6, else null. `adaptDay` never throws: an adapter
error becomes `{ ok:false, errors:[...] }`.

### 2.5 Tests `tests/pos-adapters.test.js`

Per adapter, on a hand-made fixture of the same Saturday as `TOAST_SAME_DAY`:
1. `validateDay(day).ok`.
2. Unit conversion to the cent (minor units divided once).
3. `JSON.stringify(withoutPeople(day))` contains no fixture name.
4. Gaps listed instead of guessing; `null` not `0`; `figuresAllowed` reflects them.
5. `summarizeDay(day)` equals the pinned Toast totals where the POS reports
   the same things, and `summarizeToast(daysToFiles([toExportRows(day)]))`
   equals the Toast result on those fields.
6. `detectPos` picks the right id on each fixture and `null` on `{}`.
7. Generic: a messy CSV (reordered, renamed, extra columns) maps; `unmapped`
   and `cannot` are filled; a day-level CSV yields `manualDays`, no orders.
8. `adaptDay` on garbage returns `ok:false` and does not throw.

---

## 3. Pooled patterns and benchmarks (builder `patterns`)

### 3.1 `lib/ai/patterns.js` (pure)

One pattern per room, rebuilt nightly over the room's recent history. **Not one
per day**: a dated daily record would fingerprint a restaurant.

```
PatternRecord = {
  v: 'pattern-1',
  cohort: { format, region, size, key },
  month: 'YYYY-MM',                 // month of the latest day used
  weeks: '8-12'|'13-26'|'27-52'|'53+',               // WEEK_BUCKETS: history length used
  covers: '<250'|'250-499'|'500-999'|'1000-1999'|'2000-3999'|'4000+'|null,  // COVER_BUCKETS: mean covers a week
  dow:      number[7] | null,       // covers by weekday (0 = Sun), index vs the room's own weekday mean (mean 1)
  dowSales: number[7] | null,       // net sales by weekday, same index
  season:   number[12] | null,      // covers by calendar month, index vs own monthly mean; null under 52 weeks
  daypart:      { morning, lunch, dinner, late } | null,   // share of covers (sums to 1)
  daypartSales: { morning, lunch, dinner, late } | null,   // share of net sales (sums to 1)
  hours: number[7][24] | null,      // per weekday, share of the day's covers by local hour (each row sums to 1 or is all 0 for a closed day)
  mix: { food, drink, other } | null,                      // share of sales by class (sums to 1)
  labor: number | null,             // labor cost / net sales, from d.week.labourRate
  compsVoids: number | null,        // (d.staff.types.comps.week + d.staff.types.postVoid.week) / d.week.net
  gaps: string[]                    // subset of PATTERN_GAPS: 'covers','hours','season','mix','labor','compsVoids'
}
DAYPARTS = [{id:'morning',from:5,to:11},{id:'lunch',from:11,to:16},{id:'dinner',from:16,to:22},{id:'late',from:22,to:29 /* to 5am next day */}]
MIX_CLASSES = ['food','drink','other']   // class from menu category: /drink|bev|wine|beer|liquor|cocktail/i -> drink; blank -> other; else food
PATTERN_MIN_WEEKS = 8
PATTERN_WINDOW_WEEKS = 52             // at most the last 52 weeks are used
INDEX_PLACES = 3                      // every index and share rounded to 3 places
INDEX_MAX = 5                         // indexes clamped to [0, 5]
```

Exports:

```
regionOf(state: string|null) -> REGIONS member
cohortOf(d) -> { format, region, size, key }               // from situationOf(d)
buildPattern({ d, series, today }) -> { pattern: PatternRecord } | { pattern: null, why: string }
  // d: derived room (model.js). series: Covercast series { days, hours? } (series.js).
  // Uses only days <= today, skips closed days, needs PATTERN_MIN_WEEKS of known days.
  // Any part it cannot compute is null and named in gaps; never 0.
shareablePattern(x: unknown) -> { ok: true, pattern: PatternRecord } | { ok: false, why: string }
  // The strict allow-list validator. Rejects (never trims) on: any key outside the
  // PatternRecord keys, at any depth; wrong v; cohort not exactly the four keys with
  // allowed values and a key string that matches; month not /^\d{4}-(0[1-9]|1[0-2])$/;
  // weeks/covers not a bucket; arrays of the wrong length; any number not finite,
  // outside [0, INDEX_MAX] for indexes or [0, 1] for shares, or with more than
  // INDEX_PLACES decimals; shares not summing to 1 within 0.01; any string value
  // outside its closed vocabulary (so no free text can ride along); gaps not a subset.
cellOf(pool: PoolPattern[], cohort, { group?, min = K_ANON, ladder = COHORT_LADDER }) ->
  { level: 'cell'|'format_size'|'format'|null, rows: PoolPattern[], restaurants: number, groups: number }
  // First ladder level whose rows (other groups only when group is given) meet min. rows empty below it.
kAnonymous(rows: PoolPattern[], min = K_ANON) -> boolean    // distinct locations >= min.restaurants AND distinct groups >= min.groups
patternFacts(result) -> Fact[]       // one fact 'network:pattern': whether this room's pattern is shared and what it holds, in plain words
```

What a pattern never holds: a name of any kind, a date finer than a month, an
address or city, a dollar amount, a price or check average, a menu item or
category name, a channel mix (left out with the private levers until legal
review), a count finer than a bucket, an id.

### 3.2 `lib/ai/benchmarks.js` (pure)

```
BENCH_MIN = { restaurants: 10, groups: 3 }
BANDS = ['bottom fifth','second fifth','middle fifth','fourth fifth','top fifth']
BENCH_METRICS = [
  { k: 'labor',      label: 'Labor, share of sales',            better: 'low',     of: (p) => p.labor,             topic: 'labor', go: 'labour' },
  { k: 'compsVoids', label: 'Comps and voids, share of sales',  better: 'low',     of: (p) => p.compsVoids,        topic: 'comps', go: 'controls' },
  { k: 'weekend',    label: 'Covers on Friday and Saturday',     better: 'neutral', of: (p) => p.dow && (p.dow[5] + p.dow[6]) / 7, topic: 'track', go: 'how' },
  { k: 'dinner',     label: 'Dinner share of covers',            better: 'neutral', of: (p) => p.daypart?.dinner,   topic: 'track', go: 'how' },
  { k: 'drink',      label: 'Drinks, share of sales',            better: 'neutral', of: (p) => p.mix?.drink,        topic: 'track', go: 'how' },
]
benchmark(pool: PoolPattern[], own: PatternRecord, { group?: string }) -> {
  on: boolean,                                   // pool meets NETWORK and the cell meets BENCH_MIN
  need: { pool: NETWORK, cell: BENCH_MIN },
  have: { restaurants: number, groups: number }, // in the cell used (or the best cell found, when off)
  level: 'cell'|'format_size'|'format'|null,
  simulated: boolean,
  rows: [{ k, label, better, own: number|null, band: 0..4|null, bandLabel: string|null,
           cohortN: number, claim: 'Observed', say: string }],
  why: string                                    // plain sentence when off: what is missing
}
benchmarkSay(row) -> string     // the sentence a consultant may say
benchmarkFacts(b) -> Fact[]     // ids 'bench:<k>'; nothing when !b.on
```
Rules: the viewer's own group is left out of the cohort. A row's `band` is the
room's position among the cohort's values by rank, as a fifth. **Never return
a cut point, median, min, max or any other restaurant's value.** A row whose
cohort has fewer than BENCH_MIN values for that metric is `band: null` with
`say` naming what is missing. `say` example: "Among 14 restaurants like yours,
your labor share is in the middle fifth." It never turns a band into dollars
and never says "you could save".

The cohort moves in steps (`heldMembers`, `REFRESH_MIN = 3`): each room keeps
who its benchmark was last drawn from (snapshot kind `network.held`, hashed
member keys only, left out of the group's export), and restaurants of its kind
that joined since count only once three have. One that left is taken out at
once. So a band that moves never tells the viewer where one newcomer sits.

### 3.3 Tests

`tests/patterns.test.js`: index math on a hand-made series (dow mean 1, hours
rows sum to 1); gaps instead of zeros (no hours, under 52 weeks, no labor);
`shareablePattern` rejects each forbidden thing (extra key, nested extra key,
a name string, a dollar-sized number, a long decimal, a date, a bad vocabulary
value); **breach test** (section 8.3); `cellOf` ladder and own-group exclusion;
`kAnonymous` at 4/5 restaurants and 2/3 groups; determinism.
`tests/benchmarks.test.js`: off below NETWORK and below BENCH_MIN (with `why`);
bands correct on a synthetic cohort; output JSON contains no other
restaurant's value (assert none of the cohort's values appears); own group
excluded; facts only when on; `simulated` carried.

---

## 4. Models that learn across restaurants (builder `models`)

The builder does **not** edit `select.js`, `engine.js`, `methods.js`,
`index.js`, `ranker.js` or `brain.js`. It exports hooks; the wiring step
connects them. The prior is **not** added to `METHODS` (that would silently
change V1 and every pinned figure).

### 4.1 `lib/data/forecast/network-prior.js` (pure)

```
Prior = {
  v: 'prior-1', cohort: string /* cohort key */, level: 'cell'|'format_size'|'format',
  restaurants: number, groups: number,
  dow: number[7],                  // pooled median of dow indexes, renormalized to mean 1
  season: number[12] | null,       // only when >= K_ANON restaurants in the cell have a season
  hours: number[7][24] | null,     // per weekday, pooled median shares, each row renormalized to sum 1
  through: 'YYYY-MM',              // the last month any pattern behind it covers (point in time)
  simulated?: true
}
PRIOR_STRENGTH = 0.25     // weeks of the room's own same-weekday history that weigh as much as the prior
PRIOR_LEVEL_DAYS = 56     // days of the room's own data that set its level
PRIOR_LEVEL_ALPHA = 0.1   // the level is an EWMA: each newer known day moves it by this share
LADDER_GROUPS = 6         // groups at a finer cohort level that weigh as much as the coarser level
PRIOR_MIN_DAYS = 7        // known days before the prior forecasts at all
YOUNG_FROM = 42           // days of history before the young-room check can run
// young rooms: YOUNG_FROM <= days < TUNING.minHistory + 60 (pickModels' own floor)

fitPrior(rows: PoolPattern[], { cohort: string, level, minRestaurants = 5, minGroups = 3 }) -> Prior | null
  // rows: one cohort cell, already chosen by the caller. null below the minimums.
knownAt(prior: Prior, D, o: number) -> boolean
  // the point-in-time rule: true only when prior.through is a month before D[o]'s month.
  // One rule for the whole prior, in the young-room check and live. A prior without `through` is never known.
blendDow(prior: Prior, D, o: number) -> number[7]
  // per weekday: (n_wd * own_wd + PRIOR_STRENGTH * prior.dow[wd]) / (n_wd + PRIOR_STRENGTH),
  // own_wd from the room's known days <= o only (n_wd = known same-weekday days, capped at 8). Mean 1.
priorDay(D, o: number, t: number, prior: Prior | null) -> number | null
  // dow = blendDow(prior, D, o); z = v / dow[wd] over the last PRIOR_LEVEL_DAYS known, non-skip days <= o
  // level = mean of the oldest PRIOR_MIN_DAYS z, then an EWMA (PRIOR_LEVEL_ALPHA) over the newer ones
  // forecast = level * dow[D[t].wd]. The pooled season is kept in the prior but no day forecast uses it.
  // null when prior is null, not knownAt(prior, D, o), or fewer than PRIOR_MIN_DAYS known days <= o.
  // Reads nothing after o.
priorMethod(prior: Prior | null) -> { label: 'Restaurants like yours: weekday shape', fn: (D, o, t) => number | null }
  // the same shape as a METHODS entry, for the wiring step's walk and solo use. Never put in METHODS.
priorShape(prior: Prior | null, wd: number) -> { shares: Map<number, number>, from: 'network' } | null
  // the hourly fallback when engine.shapeFor() returns null (manual rooms). Same `shares` Map shape as shapeFor.
pickPrior(series, { prior, signals = {} }) -> {
  ready: boolean, why?: string,
  tasks?: { day: ReturnType<typeof choose> & { unit: 'covers per day' } },
  uses?: { day: 'v1' | 'prior' }
}
  // Young rooms only. Walks V1 at h=1 (engine.walk) over the available days and scores rows
  // { t, actual, v1, prior } on the days both can forecast (a day the prior cannot forecast, e.g.
  // not knownAt yet, is scored for neither) with select.choose(rows, ['v1','prior']) after splitting by unique t
  // exactly as select.js split() does (half 0 before the median t; quarters 0/1 within half 0).
  // choose's own rules apply unchanged (MARGIN 5%, both quarters, holds up on half 1, n >= 10 per half).
  // Outside the young range: { ready:false, why }.
priorStatus({ prior, have: { restaurants, groups }, need }) -> { on: boolean, say: string }
  // e.g. 'Off: 3 of 20 restaurants like yours so far.' Never says 'on' for a simulated prior.
priorFact(status) -> Fact     // id 'forecast:network', topic 'track', go 'how'
shrinkLadder(fits: Prior[]) -> Prior
  // fits finest first (cell, format_size, format, whichever qualify). Each key's dow and hours are
  // pulled down the ladder: coarsest first, each finer level weighted groups / (groups + LADDER_GROUPS).
PRIOR_TRAINER: Trainer        // section 6.1; fits every key through the whole ladder, then shrinkLadder
```

**Serving the prior (open).** Under `knownAt`, a prior refitted from this
month's pool is not known on any day of this month, and a young room's scored
days all fall in or before it. So `server/network-layer.ts` `priorFor()`,
which refits from the current pool, never has the young-room check pick the
prior, and every young room keeps V1. Serving it needs a prior frozen from
patterns that end before the room's first scored days (for example, keep the
promoted prior at each month end). That is stored state: a design decision for
the server, and possibly a migration, which needs Ramidu's go-ahead.

**Wiring contract for the prior** (done by `wire`, listed so `models` can test
against it): `pickModels` adds `row.prior = priorDay(D, row.t - h, row.t, prior)`
on each day row and `'prior'` to the day candidates **only when a prior is
passed**; `forecast()` accepts `model: 'prior'` and computes it through
`priorMethod(prior)` with its own range from its own misses; shapeFor's null
branch falls back to `priorShape`. With no prior, every output is
byte-identical to today.

### 4.2 `lib/ai/network-ranker.js` (pure)

Trained on pooled decision records (`shareable()` form). Label: **1 when
`done === 'tested'`, 0 when `done === 'set_aside'`** (the pooled analog of the
room ranker's approved / set aside). Outcome fields (`ending`, `measured`,
`heldWeeks`, `exec`, `design`) are never features (they are known only after
the decision).

```
NET_FEATURES = [ ...topic x kind cells `topic:${t}|kind:${k}`, ...topic x format cells `topic:${t}|format:${f}`, 'bias' ]
  // indicators only; topic from the record's lever via CONSULTANTS. No size and no `est`: in the pooled
  // form only a tested call carries an estimate, so `est` (or its absence) would give the label away.
NET_MIN = { restaurants: 20, groups: 5, rows: 200 }      // before any fit
NET_FIT = { minCells: 3, fallback: 20, minStrength: 1, minSpread: 1e-4 }
  // empirical-Bayes shrinkage (beta-binomial, method of moments): how strongly a thin cell's rate is
  // pulled toward its parent (lever x kind -> lever -> all calls; lever x format -> lever)
toNetworkExample(example: { topic, kind }, situation) -> NetExample   // a room's moveExample() row + situationOf(d)
recordExample(record) -> NetExample & { label: 0|1 } | null           // a pooled record; null when open or private lever
trainNetworkRanker(rows: NetExample[], { cellOk }) -> { version: 'net-ranker-2', weights, mean, sd, n }
  // score = logit(rate[lever,kind]) + logit(rate[lever,format]) - logit(rate[lever]), written as weights.
  // cellOk(kind, key): the trainer's per-cell floor; rankerTrainer.fit passes one of max(3, K_ANON)
  // restaurants and groups, and a cell below it keeps its parent's rate.
scoreNetwork(model, ex) -> number      // 0.5 on version or length mismatch
leverRateScore(trainRows) -> (ex) => number   // the rules baseline on pooled data: the lever+kind tested rate in training rows (Laplace)
evaluateNetworkRanker(pool: PoolRecords[]) -> {
  n, restaurants, groups, auc: number|null, baselineAuc: number|null, use: boolean, reason: string
}
  // Leave one restaurant out: for each restaurant, fit on every record NOT from that restaurant's
  // group, score that restaurant's records. AUC over all held-out scores vs leverRateScore on the
  // same rows. use = auc >= baselineAuc + MARGIN and >= the chance floor (ranker.js formula).
pickNetworkRanker(roomExamples: any[], model, situation, { roomReport }) -> { use: boolean, model, report }
  // The per-room gate, run on rooms the model never saw (the pool excludes the viewer's group).
  // Rows: the room's answered examples (label 0/1, valid `at`), the same rows ranker.js uses.
  // n >= 55 (room ranker in play): compare on the room's newest 30% only (the room ranker's holdout):
  //   use = netAuc >= max(ruleAuc, roomReport.modelAuc ?? ruleAuc) + MARGIN and >= floor.
  // 15 <= n < 55: compare on all n (the network never saw them) against rules only, same rule.
  // n < 15 or one label only: use false, reason says what is missing.
networkRank(moves, toExample, pick) -> moves
  // learnedRank's exact semantics (urgent moves: loop, source 'noticed' or 'today' keep their slots),
  // tags `networkRank: true`. Untouched when !pick.use.
networkRankerFact(report) -> Fact      // id 'learn:network-ranking'; never claims to beat a person or consultant
RANKER_TRAINER: Trainer               // section 6.1
```

**Wiring contract for the ranker** (`wire` edits `brainRank`): after
`rankBySignals`, if `pickNetworkRanker(...).use` then `networkRank(...)`, else
the existing `learnedRank(pickRanker(...))`. Never both. Sample rooms never get
a network model.

### 4.3 Tests

`tests/network-prior.test.js`: `fitPrior` null below minimums; dow mean 1,
hours rows sum 1; `blendDow` moves from prior to own as history grows;
`priorDay` never reads after `o` (mutate `D[t..]` and assert the same value);
`pickPrior` uses the prior only when `choose` says heldUp (one fixture where it
helps: a young room shaped like its cohort; one where it hurts: a room unlike
its cohort, which keeps v1); `priorShape` null with no hours; no V1 figure moves
(import `V1_KEYS` and assert `'prior'` absent); simulated label carried.
Fixtures are inline and seeded in the test file (do not import
`tests/helpers/synthetic-network.js`).
`tests/network-ranker.test.js`: features length; outcome fields ignored
(changing `ending` does not change the score); label mapping; LORO excludes the
held-out restaurant's group from its fit; true-signal pool beats lever rates;
noise pool keeps rules; per-room gate at n = 10, 30, 60; urgent moves never
move; determinism; fact copy.

---

## 5. Industry data (builder `industry`)

Public data about the industry, kept per group. **Never pooled, never typed in.**

### 5.1 `lib/data/industry/series.js` (pure)

```
INDUSTRY_VERSION = 'industry-1'
FOOD_CATEGORIES = ['beef','pork','poultry','seafood','dairy','eggs','produce','grains_bakery','fats_oils','beverages']
SeriesDef = {
  id: string,                          // 'food.index.<category>' | 'wage.floor.<ST>' | 'wage.floor.<ST>.<city-slug>' | 'calendar.holidays.US' | 'calendar.events.<ST>'
  kind: 'food_index' | 'wage_floor' | 'calendar',
  label: string,                       // plain words, e.g. 'Beef prices, producer index'
  unit: 'index' | 'usd_per_hour' | 'dates',
  region: 'US' | '<ST>' | '<ST>:<city-slug>',
  cadence: 'monthly' | 'yearly' | 'event',
  category?: FOOD_CATEGORIES member,
  source: { name: string, host: string | null, ref: string | null, page: string | null },
    // ref = the source's own series code, copied from the source's published catalog with the
    // catalog page in `page`. If the builder cannot confirm a code, ref is null and the feed reports
    // 'needs-ref'. Never guess a code.
  staleAfterDays: number               // monthly 45, yearly 400, event 30
}
SERIES: SeriesDef[]                    // the food indexes and the US holiday calendar
wageSeriesFor(state, city?) -> SeriesDef            // made on demand; source the state labor department, host null (manual) unless an allow-listed feed covers it
eventSeriesFor(state) -> SeriesDef                  // manual only
seriesById(id) -> SeriesDef | null
```
Holidays: `calendar.holidays.US` is read from `lib/data/forecast/calendar.js`
`holidaysOfYear()` (rules, source "Coversight calendar rules"). No effect size
is ever attached; Covercast learns effects per room.

### 5.2 `lib/data/industry/manual.js` (pure)

```
MANUAL_KEY = 'industry.entries'        // group action key (wired in server/actions.ts)
MANUAL_MAX = 200
ManualEntry = { id: /^[\w-]{1,40}$/, series: SeriesDef id, period: 'YYYY' | 'YYYY-MM' | 'YYYY-MM-DD',
                value: number | null, label?: string (<= 60, calendar.events only, never pooled),
                asOf: 'YYYY-MM-DD', at: ISO }
VALUE_RANGE = { index: [0, 10000], usd_per_hour: [0, 200], dates: null }   // shape bounds only, not facts
validateEntry(e) -> { ok: boolean, errors: string[] }
addEntry(list, e, now) -> ManualEntry[]        // replaces same series+period, newest MANUAL_MAX kept
entriesToPoints(list) -> IndustryPoint[]
```

### 5.3 `lib/data/industry/index.js` (pure)

```
IndustryPoint = { series: string, period: string, value: number | null, label?: string,
                  asOf: 'YYYY-MM-DD', from: 'feed' | 'manual' }
mergePoints(feed: IndustryPoint[], manual: IndustryPoint[]) -> IndustryPoint[]
  // manual wins for the same series+period (the owner corrected it); sorted by series, period
latest(points, seriesId) -> IndustryPoint | null
staleness(point | null, def, today) -> { state: 'fresh' | 'stale' | 'missing', ageDays: number | null }
changeOver(points, seriesId, { from: 'YYYY-MM', to: 'YYYY-MM' }) -> { pct: number, from, to, asOf } | null
  // null when either end is missing; pct rounded to 1 place
wageFloor(points, state, city?) -> { value: number, period, asOf, from } | { value: null, needs: string }
  // needs: 'The current minimum wage for <place>, from the state or city labor office.'
industryNeeds(points, { state, city, categories, today }) -> { series: string, label: string, needs: string }[]
supplierRiseFact({ category, supplierPct, from, to, points, today }) -> Fact | null
  // supplierPct comes from the caller (model.js invoice figures). Compares it with changeOver() for
  // food.index.<category> over the same months. id 'industry:<category>', topic 'purchasing',
  // go 'purchasing', claim 'Observed'. Say e.g. 'Your beef went up 9.0%. The beef index rose 3.1% over the same months.'
  // null when the index is missing or stale; then industryNeedsFact covers it.
wageFact(points, { state, city, today }) -> Fact     // id 'industry:wage', topic 'labor'; states only an entered or fed value, always 'a summary to confirm with payroll'
industryNeedsFact(needs) -> Fact | null              // id 'industry:needs', topic 'data', go 'inputs'
```

### 5.4 `server/industry-feeds.ts`

```ts
export const INDUSTRY_HOSTS = ['api.bls.gov', 'api.stlouisfed.org'] as const;  // official hosts only; any other host is refused
export type IndustryFeedState = 'off' | 'ok' | 'down' | 'needs-ref' | 'not-allowed';
export type IndustryFeedStatus = { series: string; state: IndustryFeedState; note: string; asOf?: string };
export async function industryFeed(def: SeriesDef, { fetchImpl = fetch, now = new Date() } = {}):
  Promise<{ status: IndustryFeedStatus; points: IndustryPoint[] }>;
export async function industryFeeds(defs: SeriesDef[], opts?): Promise<{ statuses: IndustryFeedStatus[]; points: IndustryPoint[] }>;
export function clearIndustryCache(): void;
```
- Switch-on keys: `BLS_API_KEY` (host `api.bls.gov`), `FRED_API_KEY` (host
  `api.stlouisfed.org`). No key: `state:'off'`, note names the manual path
  ("Enter it on Data inputs"). `source.ref` null: `'needs-ref'`. Host not in
  `INDUSTRY_HOSTS`: `'not-allowed'`, no request made.
- Never throws into a caller; 8 s timeout per request; 6 h in-memory cache;
  never logs, returns or includes a key in a note or URL it returns.
- Values parsed as numbers; anything non-numeric is dropped, not zeroed.
- Builder adds the two env names to the secrets list in the wiring report (not
  to CLAUDE.md itself).

### 5.5 Tests `tests/industry.test.js`

Registry: every `SERIES` entry has source, unit, region, cadence; **no entry
holds a value**; ids unique. Manual: validation bounds, replace on same
period, max kept. Readers: merge precedence, staleness at 44/46 days,
`changeOver` null on a gap, `wageFloor` needs-sentence with no entry.
Facts: `supplierRiseFact` figures come only from its inputs (`numbersOk`
style check: every number in `say` is in the inputs). Feeds (import the TS
module via vitest): off with no key, not-allowed host never calls
`fetchImpl`, needs-ref, down on a throwing `fetchImpl`, never throws, no key in
any returned string.

---

## 6. Training loop (builder `training`)

### 6.1 The shared hook (builders `models` and `training` both code to this)

```
/** One restaurant's rows for one model. `unit` and `group` are opaque and never leave lib/ai/train. */
TrainUnit = { unit: string, group: string, cohort: string, rows: any[], simulated?: true }

Trainer = {
  id: 'prior' | 'ranker',
  version: string,                        // PRIOR_VERSION | NET_RANKER_VERSION; a stored model with another version is ignored
  metric: 'shape_mae' | 'auc',
  better: 'lower' | 'higher',
  min: { restaurants: number, groups: number },   // before training at all
  toUnits(pool: { patterns: PoolPattern[], records: PoolRecords[] }) -> TrainUnit[],
  fit(units: TrainUnit[]) -> Model,                // Model is JSON-serializable and has { version }
  score(model: Model | null, units: TrainUnit[]) -> { value: number | null, n: number, restaurants: number },
  baseline(trainUnits: TrainUnit[], testUnits: TrainUnit[]) -> { name: string, value: number | null, n: number },
  shareable(model: Model) -> boolean               // true only if the model holds aggregates over >= K_ANON restaurants and no ids
}
```
- `PRIOR_TRAINER`: `toUnits` = one unit per pattern row (rows = `[pattern]`);
  `fit` = a map cohort key -> `Prior` (via `fitPrior`, per ladder level, cells
  under K_ANON left out); `score` = mean over test restaurants of the mean
  absolute difference between the prior's dow (and hours where both exist)
  and the restaurant's own (`shape_mae`, lower is better); `baseline` =
  `'all'`, one prior pooled over every training restaurant ignoring cohort.
- `RANKER_TRAINER`: `toUnits` = one unit per location (rows =
  `recordExample()` of its records, nulls dropped); `fit` =
  `trainNetworkRanker`; `score` = AUC on test rows; `baseline` =
  `'lever rates'` (`leverRateScore` fitted on train units).

`training` never imports `network-prior.js` or `network-ranker.js`; its
tests use fake trainers written in `tests/train.test.js` against this shape.
The wiring step passes the real ones and adds the end-to-end test.

### 6.2 Modules (all pure, `lib/ai/train/`)

```
dataset.js
  buildDataset(pool, trainer) -> { units: TrainUnit[], counts: { restaurants, groups, rows }, simulated: boolean, dropped: number }
    // validates every pattern with a passed-in `validate` (shareablePattern in production) and drops failures (counted)
  splitByGroup(units, { share = HOLDOUT_SHARE, salt = REGISTRY_VERSION }) -> { train: TrainUnit[], test: TrainUnit[] }
    // whole groups go to test: fnv1a32(`${salt}:${group}`) / 2^32 < share. A restaurant in test never has a
    // sister location in train. Deterministic.
  fnv1a32(s) -> number
evaluate.js
  evaluateCandidate(trainer, units) -> {
    trainedOn: { restaurants, groups, rows }, heldOut: { restaurants, groups, rows },
    candidate: { value, n }, baseline: { name, value, n }, model: Model | null, enough: boolean, why?: string
  }
    // fits on train only; the model returned is exactly the one scored (no refit on all data)
  evaluateCurrent(trainer, current: Model | null, units) -> { value, n } | null   // the model in use, on the same held-out units
registry.js
  REGISTRY_VERSION = 'registry-1'; REGISTRY_MAX = 20
  ModelRecord = {
    v: 'registry-1', model: 'prior' | 'ranker', version: number /* 1, 2, 3... */, format: string /* trainer.version */,
    trainedAt: ISO, trainedOn: { restaurants, groups, rows }, heldOut: { restaurants, groups, rows },
    metric: 'shape_mae' | 'auc', value: number | null, baseline: { name, value }, current: { version, value } | null,
    decision: 'promote' | 'keep' | 'rollback', reason: string, simulated: boolean
  }
  Registry = { v: 'registry-1', model, current: number | null, history: ModelRecord[], params: { [version]: Model } }
    // params kept only for `current` and the one before it
  emptyRegistry(model) -> Registry
  addRecord(reg, record, params?) -> Registry
  currentModel(reg, trainer) -> Model | null        // null on version mismatch
  registrySummary(reg) -> { model, current, lastDecision, lastReason, trainedOn, heldOut, simulated }  // no params; what routes return
promote.js
  PROMOTE_MARGIN = 0.05
  PROMOTE_MIN = { restaurants: 10, groups: 3 }      // held-out
  HOLDOUT_SHARE = 0.3
  decide(trainer, evalResult, currentResult) -> { decision: 'promote' | 'keep', reason }
    // promote only if: pool met NETWORK and trainer.min; heldOut meets PROMOTE_MIN; candidate beats the
    // baseline by PROMOTE_MARGIN (relative, in the trainer's direction; a trainer with a coin-flip value,
    // `chance` 0.5 for the ranker's AUC, is measured against max(baseline, chance), see beats()); and, when a current model exists,
    // beats the current on the same held-out units by PROMOTE_MARGIN; and trainer.shareable(model).
    // Anything else: keep, with the first failed rule as the reason in plain words.
  shouldRollback(trainer, currentResult, baselineResult) -> boolean
    // the current model no longer beats the baseline on fresh held-out restaurants
  rollback(reg, { at, reason }) -> Registry          // current = the previous version if kept, else null (rules / V1)
  trainStep(trainer, pool, reg, { now }) -> { registry: Registry, record: ModelRecord }
    // buildDataset -> evaluateCandidate -> evaluateCurrent -> decide | rollback -> addRecord
```

### 6.3 `tests/helpers/synthetic-network.js` (owned by `training`)

Deterministic, seeded (`mulberry32(seed)`), no `Math.random`, labeled
Simulated in its header and in every row (`simulated: true`). **Never imported
by app code** (the wiring test greps `lib/`, `server/`, `app/`, `components/`).

```
syntheticNetwork({ seed, restaurants = 40, groups = 10, formats = ['full_service','bar','cafe'], signal = 'cohort' | 'none' }) -> {
  simulated: true,
  patterns: PoolPattern[],       // valid PatternRecords (cohort-shaped dow/hours when signal 'cohort'; flat noise when 'none')
  records: PoolRecords[]         // shareable()-shaped records; tested rate depends on lever x format when signal 'cohort'
}
```

### 6.4 Tests `tests/train.test.js`

Group split: no group on both sides, deterministic, roughly the share.
`evaluateCandidate` never fits on a held-out row (fake trainer records what it
saw). Promote only above margin and minimums; keep when below `NETWORK`,
below `PROMOTE_MIN`, within margin, or not shareable; rollback when current
loses to baseline; registry keeps `REGISTRY_MAX` and params for two versions;
version mismatch ignored; every record from synthetic data has
`simulated: true`; determinism (same seed, same registry).

### 6.5 Shadow, golden set and the honesty gate

`runTraining()` in `server/network-layer.ts` works out the plain step first
(`trainStep`, pure). When its evidence is `real` (no Simulated rows), it runs
the gated step instead (`{ shadow: true, golden: true }`):

- **Shadow** (`lib/ai/train/shadow.js`): a candidate that would be promoted
  first runs quietly beside the model in use. It is promoted only after
  `SHADOW_RUNS` (7) real runs with a `PROMOTE_MARGIN` win that is beyond
  chance, and dropped after losing more than it won (or no win in 21 runs).
  The runs mostly re-read the same held-out restaurants, so they are not
  independent nights.
- **Golden set** (`lib/ai/train/golden.js`): a fixed set of held-out
  restaurants (frozen while at least `GOLDEN_MIN` = 30 remain), re-scored for
  the candidate and the model in use on every change; worse by more than
  `GOLDEN_TOL` (2%) keeps the model in use. Below 30 held-out restaurants it
  does not gate.
- **Honesty** (`lib/ai/train/honesty.js`): every record says its `evidence`
  (`real`, `simulated`, `mixed`); `servable()` also needs `promotable()`, so a
  model is never served on Simulated or mixed evidence, or from a shadow that
  did not run on real restaurants. `misspecification()` flags a gain on
  Simulated restaurants that does not hold on real ones.

A Simulated pool keeps exactly today's decisions (the benchmark is unchanged).
Covercast keeps its own per-room fixed nights and ledger in `mise.state`
(`docs/MISE.md`); that ledger is advisory and never changes `select.js`.

---

## 7. The wiring step (`wire`)

### 7.1 `server/network-layer.ts`: the store interface

```ts
export const POOLED_KINDS = ['network.records', 'network.patterns', 'network.models'] as const; // removed on a no
export const INDUSTRY_KIND = 'network.industry';   // per group, public data, NOT pooled, kept on a no

export interface NetworkStore {
  pooling(orgId: string): Promise<boolean>;                         // the one consent + sample check (= sharing())
  putPattern(orgId: string, roomId: string, p: PatternRecord): Promise<void>;   // refuses unless shareablePattern(p).ok
  removeRoom(orgId: string, roomId: string): Promise<void>;         // every POOLED_KINDS row of the room
  removeGroup(orgId: string): Promise<void>;                        // withdraw: every POOLED_KINDS row of the group, caches cleared
  loadPatterns(): Promise<PoolPattern[]>;                           // real groups whose latest network.share is yes; 60 s cache
  loadRecords(): Promise<PoolRecords[]>;                            // = loadPool()
  getRegistry(model: 'prior' | 'ranker'): Promise<Registry | null>;
  putRegistry(model: 'prior' | 'ranker', reg: Registry): Promise<void>;
  getIndustry(orgId: string): Promise<{ points: IndustryPoint[]; statuses: IndustryFeedStatus[]; at: string } | null>;
  putIndustry(orgId: string, v: { points: IndustryPoint[]; statuses: IndustryFeedStatus[]; at: string }): Promise<void>;
}
export function snapshotStore(db: Db): NetworkStore;
export function memoryStore(): NetworkStore;          // tests and the browser preview
export function isPooledKind(kind: string): boolean;
```
Snapshot layout today: `network.patterns` one row per room (`roomId` = room);
`network.industry` one row per group (`roomId` `''`). `snapshots.orgId` is a
required foreign key, so there is no global row: **`network.models`** is
written as one row per currently pooling real group (`roomId` `''`), each a
copy of the registry with `trainer.shareable()` already true, and read as the
newest copy among pooling groups. With no pooling group there is no model,
which is correct. `jobStatus`, the agents store and the group export skip
`network.models` rows (`isPooledKind`); a group's own `network.patterns` row
is its own data and stays visible to it.

### 7.2 Other wiring, in order

1. `server/network.ts`: `withdraw()` deletes every `POOLED_KINDS` row and
   clears both caches; `shareRoom` unchanged.
2. `server/ai/mise.ts` `thinkMise`: beside `shareRoom`, with the same
   `on: share && !sample`: `buildPattern({ d, series, today })` then
   `store.putPattern` or `store.removeRoom`. Series from
   `server/forecast.ts` `loadSeries`.
3. `server/jobs.ts`: `train` and `industry` added to `JOBS` with
   `cron: null`. **No new cron**: the scheduled `mise` run (vercel.json
   `30 12 * * *`, the existing slot) runs, per org, `industry` before
   `thinkMise`, and after all orgs, `train` once (global, `orgId` null, like
   `cleanup`), each recorded in `job_runs`. Reason: 14 crons already; ordering
   after `mise` is guaranteed; one slot, `maxDuration` 300 s, so `train`
   stops at `TRAIN_BUDGET_MS = 60_000` and records `skipped: time`. Run now
   allows both for owner/admin. Industry never runs for sample groups.
4. Covercast: `select.js` (`pickModels({ prior })`, day row `prior` and
   candidate only when given; `pickPrior` for young rooms), `engine.js`
   (`model: 'prior'` solo, `priorShape` fallback with `day.shapeFrom =
   'network'`), `index.js` (`prior` option; `fingerprint(stable(prior))` in
   CACHE and PICKS keys), `server/forecast.ts` (load the prior for the room's
   cohort only for non-sample groups, from the promoted `network.models`
   prior, return `prior: priorStatus(...)` beside `feeds`).
   `tests/covercast-v2.test.ts` slot candidates are not changed (no slot
   prior in this round).
5. `lib/ai/brain.js` `brainRank`: the ranker wiring in 4.2. Sample rooms get
   no network model.
6. `lib/ai/sous.js` `sousFacts`: `benchmarkFacts`, `priorFact`,
   `networkRankerFact`, `patternFacts`, `supplierRiseFact`/`wageFact`/
   `industryNeedsFact`, each from `ctx.network` (extended to
   `{ sharing, playbook, benchmarks, prior, ranker, industry }`).
7. `server/actions.ts`: `'industry.entries'`: `{ scope: 'group', writers:
   rolesWith('policy.write'), schema: z.array(ManualEntry zod).max(200) }`,
   with a `WRITER_SAYS` line. `network.share` unchanged.
8. Routes (read-only, `force-dynamic`, listed in `docs/release/routes.json`):
   `GET /api/network/benchmarks?room=` (session, any, rooms),
   `GET /api/network/status` (session, owner/admin via `can(role,'group.manage')`,
   group: consent, pool counts vs `NETWORK`, `registrySummary` per model, never
   params, ids or examples), `GET /api/network/industry?room=` (session, any,
   rooms: points, statuses, needs). Sample groups get the empty, off forms.
9. `lib/data/sniff.js`: a `generic` detector (via `detectPos`) that routes a
   recognized order-level CSV to canonical days, then `toExportRows`, then the
   existing toast bucket and review panel; day-level to the manual days path.
10. Copy: `CLAUDE.md` one rule paragraph (Network layer: this doc, the store,
    the floors, nothing pooled but patterns and records, simulated never
    shown as real); `docs/NETWORK.md` (patterns, benchmarks, models sections);
    `docs/BRAIN.md` (network ranker gate, training registry); env names
    `BLS_API_KEY`, `FRED_API_KEY` in the secrets list.
11. UI: `components/screens/brain-ui.jsx` `LearningFromYou` gains a short
    owner-facing status ("Restaurants like yours: off, 0 of 20 so far" /
    benchmark and forecast status) from `/api/network/status`. How We Work
    (`components/screens/pages/how.jsx`) already describes sharing, so its
    `SHARED` / `NEVER_SHARED` lists gain: "Your weekly rhythm as shares of
    your own average (busy days, busy hours)", "Labor, comps and drinks as a
    share of your sales"; never shared: "Dish names, prices or check
    averages", "Exact dates". No other page file changes.
12. `scripts/covercast-report.mjs`: a section headed "Restaurants like yours
    (Simulated)".

### 7.3 Wiring tests

`tests/network-layer.test.ts` (PGlite): consent and sample in one place
(`pooling`); a no removes `network.records`, `network.patterns` and
`network.models` rows and keeps `network.industry`; sample groups never write
or read; `memoryStore` and `snapshotStore` pass the same suite; constants in
section 1 equal their owners'; `synthetic-network.js` imported by no app code;
real trainers through `trainStep` end to end on the synthetic network
(Simulated); routes refuse below floors and never return params, ids or
locations; every sample room's pinned forecast and figures unchanged.

---

## 8. Privacy contract

### 8.1 Allow-list (the only things that may be pooled)

| Kind | Fields | Validator |
| --- | --- | --- |
| `network.records` | `SHARED_FIELDS` of `shareable()` | `shareable()` + `training.js leaks()` (exist) |
| `network.patterns` | `PatternRecord` keys, closed vocabularies, bounded numbers | `shareablePattern()` |
| `network.models` | registry summary + params with `trainer.shareable(model) === true` | `trainer.shareable()` |

Validators **reject, never trim**: a record with one bad field is not pooled.

### 8.2 Forbidden, always

Names (restaurant, group, person, dish, supplier), addresses, cities, emails,
phone numbers, ids of any kind leaving the pure layer, free text, dates finer
than a month in a pattern, dollar amounts, prices, check averages, raw counts
finer than a bucket, menu categories by name, anything from the private levers
(Menu, Channels), `brain.signals` taps, and anything from a sample group.

### 8.3 Minimums

Pool-wide `NETWORK` (20 restaurants, 5 groups) before anything from the pool is
shown or trained; `K_ANON` (5 restaurants, 3 groups) for any aggregate cell;
`BENCH_MIN` (10, 3) for a benchmark; `MIN_LOCATIONS` (3) per playbook lever;
`PROMOTE_MIN` (10 held-out restaurants, 3 groups) before a model is promoted.
Never fewer than 3. The viewer's own group never counts toward what it is
shown.

### 8.4 Consent

`network.share` (group, owner only, off by default). Yes takes effect on the
next Mise pass; no removes every `POOLED_KINDS` row at once (`removeGroup`)
and clears caches; reads re-check the latest choice per group. Sample groups
never pool whatever they choose. `pooling(orgId)` is the only check.

### 8.5 What a breach test looks like

Each builder that produces something poolable has one:
1. Build the input with **canaries** in every free field: restaurant name
   `"Canary Bistro"`, person `"Zed Canaryman"`, email `"zed@canary.test"`,
   dish `"Canary Burger"`, supplier `"Canary Foods"`, address
   `"1 Canary Way"`, and money values with a marker cent (`1234.57`).
2. Produce the pooled form; `JSON.stringify` it; assert no canary string, no
   `@`, and none of the marker money values (or their 2-decimal forms)
   appears.
3. Add one forbidden key at each depth and assert the validator rejects the
   whole record.
4. For aggregates: below the minimum, assert the output holds no value at all
   (not a partial).
5. For routes (wire): call as GM, floor, sample owner and a group that said
   no; assert the refused or empty form, and that no response body contains
   an `orgId`, `roomId` or `location` string from the fixture.

---

## 9. Tables to add later (not built now)

When the network is real, these replace snapshot kinds behind the same
`NetworkStore` interface (only `snapshotStore` changes):

- `network_patterns (location_hash, group_hash, cohort_key, month, data jsonb, at)`:
  one row per room, no org foreign key, hashes salted per deployment.
- `network_models (model, version, data jsonb, decided_at)`: one global
  registry, no per-group copies.
- `industry_points (series, period, value, as_of, source)`: shared public
  data, read by every group; manual entries stay per group in `actions`.
- `network_consent_log (org_id, on, at, by)`: if the actions history is no
  longer enough for audit.

Each needs Ramidu's go-ahead for the migration.

---

## 10. File ownership (no file has two owners)

| Step | Owns (creates or edits) |
| --- | --- |
| `pos` | `lib/data/pos/clover.js`, `lib/data/pos/lightspeed.js`, `lib/data/pos/revel.js`, `lib/data/pos/spoton.js`, `lib/data/pos/generic.js`, `lib/data/pos/index.js`, `lib/data/pos/canonical.js` (`POS_SOURCES` line only), `tests/pos-adapters.test.js`, `tests/pos-canonical.test.js` (broken-source example only), `tests/helpers/pos-fixtures.js` |
| `patterns` | `lib/ai/patterns.js`, `lib/ai/benchmarks.js`, `tests/patterns.test.js`, `tests/benchmarks.test.js` |
| `models` | `lib/data/forecast/network-prior.js`, `lib/ai/network-ranker.js`, `tests/network-prior.test.js`, `tests/network-ranker.test.js` |
| `industry` | `lib/data/industry/index.js`, `lib/data/industry/series.js`, `lib/data/industry/manual.js`, `server/industry-feeds.ts`, `tests/industry.test.js` |
| `training` | `lib/ai/train/dataset.js`, `lib/ai/train/evaluate.js`, `lib/ai/train/registry.js`, `lib/ai/train/promote.js`, `tests/train.test.js`, `tests/helpers/synthetic-network.js` |
| `wire` | `server/network-layer.ts`, `server/network.ts`, `server/ai/mise.ts`, `server/jobs.ts`, `server/forecast.ts`, `server/actions.ts`, `server/team.ts` and `server/agents/store.ts` (skip `network.models` only), `lib/data/forecast/select.js`, `lib/data/forecast/engine.js`, `lib/data/forecast/index.js`, `lib/ai/brain.js`, `lib/ai/sous.js`, `lib/data/sniff.js`, `app/api/network/benchmarks/route.ts`, `app/api/network/status/route.ts`, `app/api/network/industry/route.ts`, `app/api/jobs/route.ts` (job list copy), `docs/release/routes.json`, `CLAUDE.md`, `docs/NETWORK.md`, `docs/BRAIN.md`, `components/screens/brain-ui.jsx`, `components/screens/pages/how.jsx` (`SHARED`/`NEVER_SHARED` only), `scripts/covercast-report.mjs`, `tests/network-layer.test.ts` |
| architect | `docs/NETWORK_LAYER.md` (this file) |

Not touched by anyone in this round: `vercel.json`, `server/db/schema.ts`,
`server/db/migrations/*`, `server/pos-sync.ts`, `lib/data/toast.js`,
`lib/ai/ranker.js`, `lib/ai/record.js`, `lib/ai/network.js`,
`lib/ai/casebook.js`, `lib/data/forecast/methods.js`, `lib/data/model.js`,
`tests/covercast-v2.test.ts`, `tests/forecast.test.ts`.

## 11. Order and parallelism

`pos`, `patterns`, `models`, `industry`, `training` run in parallel. Cross-step
imports are not allowed among them (each takes the other's constants as
parameters with the defaults in section 1, and its own inline fixtures).
`wire` runs last, connects them, and owns every end-to-end test.

## 12. Open questions for Ramidu

1. `toast.js channelOf()` reads a plain "Delivery" label as dine-in. Fixing it
   may move pinned figures. Fix now, or keep adapters on app-named labels?
2. Channel mix is left out of patterns with the private levers. Keep it out
   until a lawyer signs off?
3. Manual industry entry has an action key and a route but no screen in this
   round (page files are out of scope). Where should the form live?
4. `network.models` is copied per pooling group until a global table exists.
   Acceptable until the first migration?
5. Floors: `K_ANON` 5/3, `BENCH_MIN` 10/3 and `PROMOTE_MIN` 10/3 sit beside
   `NETWORK` 20/5 and Comparison's 40. Confirm or set them.


## Addendum: the chance floor (added after review)

`decide()` also asks that a candidate's pooled win holds across the held-out
groups one by one: `evaluateCandidate()` returns `wins` (`winsOn()`: groups
won, lost, tied against the baseline) and `beyondChance()` runs a one-sided
sign test at `CHANCE_ALPHA` 0.05. Groups are the unit because sister
restaurants move together. In practice a model needs five or more held-out
groups, all or nearly all won. On seeded noise networks this keeps a noise
model out on all but a rare seed; it is a statistical floor, not a guarantee.

## Addendum: a baseline below a coin (added after review)

`beats()` compares in relative terms, and AUC is symmetric around 0.5, so a
lever-rate baseline below 0.5 on the held-out groups made the bar easy: on
one Simulated seed a candidate at 0.517 passed a baseline of 0.459 (0.459 x
1.05 = 0.482) while being no better than a coin on those calls. A trainer now
names its metric's coin-flip value (`chance`, 0.5 on the ranker trainer), and
`beats()` measures against the stronger of the baseline and that value, in
promotion, head to head and rollback alike. A trainer without `chance` (the
prior's shape error) is unchanged.
