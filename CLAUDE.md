# coversight-demo

A clickable demo of the finished Coversight product on a sample restaurant
group (Rosewood: Oakland, Berkeley, Walnut Creek). Next.js on Vercel with a
Postgres (Neon) backend and real logins; with no database it falls back to the
browser-only demo. It is a sales and investor tool, separate from the platform
monorepo (`ramidurekawa-prog/streamlinekitchenco-platform-monorepo`); nothing
here ships to customers.

## Rules

- **Numbers are computed, never typed.** All data lives in `lib/data/seed.js`;
  every figure comes from `lib/data/model.js`; screens read the current room
  via `CV_D` from `components/screens/core.jsx`. `tests/figures.test.js` and
  `tests/data.test.js` pin the headline figures and check every room's totals
  close. If a pinned figure moves, change it deliberately.
  The sample's findings are written in the seed (`room.candidates`); a real
  room finds its own in `lib/data/findings-own.js` (one detector per lever,
  Estimated or Modeled, `needs` holds it on a feed that is not current, never
  a person's name). `tests/findings-own.test.js` grades it per stage. Two
  findings that clash (same dollars via `overlaps`, same dish, same server
  hours) never share a plan (`lib/data/clash.js`); a real room's closed tests
  move each finding's odds (`lib/data/odds.js`, applied by `server/dataset.ts`
  and `components/engine.js` alike; never the sample, never a bookable rate).
- **Verified rates are frozen.** Inputs (`lib/data/apply.js`) may move
  estimates, observed figures and detectors, never a packet's bookable rate.
- **Room content** (queues, meetings, narrative) is per room in the seed and
  uses `{tokens}` filled by the model; `tests/data.test.js` fails on any
  unresolved token.
- **Every dollar carries a claim strength** (Estimated, Modelled, Causal,
  Bookable, Observed, Calculated for plain arithmetic on the room's own rows)
  with its icon, never colour alone.
- **Design system:** tokens and kit classes in `app/globals.css` come from the
  monorepo's design system. Use existing classes before adding new ones. The
  app's one scale (type sizes, two radii `--r-ctl`/`--r-box`, `--shadow-box`/
  `--shadow-pop`, motion) is `app/system.css`, written down in
  `docs/DESIGN_SYSTEM.md` and, with tokens, charts and voice, `DESIGN.md`: no new sizes, radii or shadows beside it, no
  gradients, coloured card stripes, uppercase labels or sparkle icons.
- **Pages:** one file per page at `components/screens/pages/<pageId>.jsx`.
  The menu (`CV_NAV`, drawn by `Sidebar` in `components/shell.jsx`) is a bar of sections, always in view (Daily, Reports,
  Guests & sales, Team & shift, Food & drink, Savings & books; Help and Settings at the foot; four pages or fewer each).
  Pressing one slides a panel over the page with its pages, each one's `about` line and its tabs; picking a page puts
  the panel away. The top bar reads section, page, tab. Section pictures are `components/nav-art.jsx` (Phosphor
  duotone): the one place pictures lead, asked for by Ramidu 2026-12-25. Pages that share a sidebar entry are
  tabs drawn by the shell (`CV_TABS`), and setup pages sit behind the Settings
  gear (`CV_SETTINGS`). A page folded into another one (`CV_FOLDED`) keeps its
  URL, opens from inside that page and gets a back link from the shell. A new
  page must be in one of them.
  Add a screen in `lib/pages.js` (title, icon, nav group) and import it in
  `components/screen.jsx`; `tests/routes.test.js` enforces all three. Helpers
  used by more than one page live in `components/screens/*.jsx`. When several
  agents work on pages at once, follow `docs/PAGE_THREADS.md`. Id
  screens (`/packet/:id`, `/finding/:id`) list their ids in `lib/pages.js`.
- **Icons:** lucide-react, imported by name in `components/kit.jsx`. A new icon
  must be added there (`tests/icons.test.js` catches misses). Only icons that are
  truly needed draw (Ramidu, 2026-12-02): `Icon` shows only the glyphs in
  `MEANINGFUL` (tick, close, chevrons, back arrow) unless `keep` is passed:
  claim marks, sort arrows, the search box and icon-only controls. Status is
  said in words and colour; checklist rows use `RowMark`. Labelled buttons
  carry no icon. Never add a decorative icon.
- **Dependencies:** latest stable behind pnpm's 14-day release-age gate, same
  as the monorepo's ADR-0010. Exceptions go in `minimumReleaseAgeExclude`
  with a reason.
- **Branching:** never iterate on `main`; work on a branch and open a PR. Agent
  PRs open with `## Quick Understanding` (plain language) and end with
  `## Unattended-run uncertainties`. Never merge your own PR.
- **Backend:** `server/` (Drizzle schema + migrations, Better Auth, org and
  input services), `app/api/*` routes. The dataset is stored seed-shaped per
  room and kind (`room_data`) so `lib/data/model.js` still computes every
  figure; never compute figures on the server differently from the browser.
  Every account and every "try the sample" visitor gets a private copy of the
  sample group. Schema changes: edit `server/db/schema.ts`, then
  `pnpm db:generate` and commit the migration. `tests/server.test.ts` runs
  against PGlite (no Postgres needed). Vercel Preview shares production's
  database: only a production deploy runs migrations (`server/db/migrate-guard.js`),
  and a preview link is real data. Never push a migration without Ramidu's go-ahead.
- **Operator decisions** (cleared cards, approvals, meetings, fences, plan
  hours, the period package) use `useSaved(key, initial)` from
  `components/engine.js`; each key needs a zod schema and scope in
  `server/actions.ts` `ACTION_KEYS`, or the server refuses it.
- **Jobs and tests:** `server/jobs.ts` (sync, links, detection, proof, reverify, billing, cleanup, sous, mise)
  run from Vercel Cron (`vercel.json` → `/api/cron/<job>`, `CRON_SECRET`) or
  "Run now". Test windows (`server/proof.ts`) are measured in weeks of the
  room's *data* via `lib/data/readers.js` and closed with `lib/data/pilot.js`;
  never book anything outside `windowState`.
- **Ingestion lanes.** Every lane ends in the same reader and checks; never
  compute a figure differently by lane.
  - *Lane 1, POS:* `server/pos-sync.ts` pulls Toast's Standard API a business
    day at a time into `pos_days` (rows shaped like the exports by
    `lib/data/toast-api.js`) and rebuilds the room's `toast` input with
    `summarizeToast()`. Nightly `sync` job (hourly needs Vercel Pro: Hobby rejects sub-daily crons at deploy); 13-week backfill over several runs.
  - *Lane 1b, no API key* (`server/pos-feeds.ts`, Connect your POS): Toast's nightly SFTP export (a key pair per
    group, private half sealed; the owner adds the public key in Toast Web and types Toast's username and export
    IDs; the last 7 nightly folders are read), and Square and Clover sign-in (OAuth with a signed state bound to the
    person and group; tokens sealed and renewed; locations matched to rooms; 13-week backfill like Lane 1). Days land
    in `pos_days` (sources `toast-sftp`, `square-api`, `clover-api`; a Toast API day always wins) and go through
    `rebuildRoom()`. Run by the nightly `sync` job. Connections live in `snapshots` kinds `conn.*` (no migration),
    which `exportOrg` and the agents' store leave out. Switched on by `SQUARE_APPLICATION_ID`/`_SECRET`
    (`SQUARE_ENV=sandbox`) and `CLOVER_APP_ID`/`_SECRET` (`CLOVER_REGION`); without them the cards say so.
    Clover's removed items come from its voided line items list (`voidedItems` in `fromClover`; a list not in that
    shape leaves voids unknown). A POS that sends clock hours with no overtime split has it worked out in
    `rebuildRoom` (`lib/data/pos/overtime.js`, `rulesFor()`, Monday to Sunday, Calculated; a split the POS sent is
    never touched). Square and Clover carry no guest count or table in their APIs. For a room fed only by those two, with no guest count on any order,
    `rebuildRoom` estimates guests from the mains on each check (`lib/data/pos/guests.js`, Estimated) and marks the
    room (`toast.guestsEstimated` → `room.fromToast.guestsEstimated`): the top bar says "Guests estimated" on every
    page, Sous says so, the number check offers no guest figure, and `guestFit` refuses, so nothing bills against an
    estimate (`bookSwitchbacks` skips server-hours there too, and `buildPattern` pools no covers). A room whose POS sends counts is never estimated (blanks stay missing); never guess a table.
    Clover keeps no pay rates: the owner types each person's once (`payPeople`/`savePayRates`, in `conn.clover`,
    names and rates to the owner only) and `rebuildRoom` prices unpaid hours with `lib/data/pos/pay.js` (Calculated,
    straight time; a person with no rate stays unpriced).
    Micros (Oracle Simphony) signs in with the group's own Business Intelligence API account (`connectSimphony`:
    Oracle hosts only, password used once and never kept, source `simphony-api`, `lib/data/pos/simphony.js`); Aloha
    is files only (NCR admits partners only), and its card says so. SpotOn uses its POS Export API with the key
    SpotOn issues and typed location IDs (`connectSpotOn`: only `restaurantapi.spoton.com`, `x-api-key`, each
    location checked first; source `spoton-api`; `spotOnExportInput()` in `lib/data/pos/spoton.js` rolls each line up
    with its priced modifiers and counts the guests on each check; days older than about 85 days are not asked for).
  - *The schedule* (`server/schedule-feeds.ts`, dispatched by `shiftsOf` in `server/sevenshifts.ts`): one tool per
    group in `staff_connections` (`provider`: 7shifts, homebase, sling, fourth, square; no migration). Each is
    checked, what it needs is sealed as JSON in `tokenSealed` (a Sling password is never kept; Square Shifts reuses
    the Square sign-in), and its shifts come back in 7shifts' shape so Today and the schedule history read them the
    same. A typed address is only ever called when it is the vendor's own host.
  - *What a POS doesn't hold* (`server/books-feeds.ts`, card in `components/screens/books-feeds.jsx`): MarginEdge
    invoices with the restaurant's own read-only API key (`conn.marginedge`, key sealed, only `api.marginedge.com`
    called, a reply not in its API's shape saves nothing). The nightly `sync` job reads 13 weeks, then only what is
    new, into the `invoices` input through `checkRows` and `commitInput`; a line that fails a check holds the run.
    Every other tool (`MORE_DATA`: accounting, payroll, delivery apps, reservations, stock) reads "Coming soon" with
    what to do until then; add a tool there, and never write a connector for an API whose shape has not been read.
    Toast's nightly export also keeps `KitchenTimings.csv` (raw payload kind `kitchen`), handed to `rebuildRoom` as
    `extra.kitchen`; a rebuild with no kitchen rows keeps the ticket times the room had.
  - *Logos* (`components/screens/brand-mark.jsx`, files in `public/logos/`): a connection card shows a real logo
    only when its file is there; otherwise a plain initials tile. Never draw or approximate another company's logo.
  - *Connect your POS, the page:* the person picks their POS first (`POS_CHOICES` in `pages/connect.jsx`, remembered
    on the device) and sees only that system's cards; the schedule picker includes "enter by hand". A connection
    that waits on Coversight's own keys reads "Coming soon". Every typed field has a "where to find this" tip
    (`FieldLabel` in `components/screens/field-help.jsx`: hover, focus or tap); write one for any new field.
  - *Toast exports:* `lib/data/toast.js` reads Toast's data-export CSVs in the
    browser into the `toast` input kind; `server/toast-schema.ts` bounds it.
  - *Lane 2, easy imports:* `lib/data/sniff.js` reads anything dropped or
    pasted (CSV/TSV, .xlsx via `lib/data/xlsx.js`, zips) and classifies each
    table; the Data inputs review panel still validates and previews it.
    `server/links.ts` fetches Google Sheets / Dropbox links (those hosts only)
    and re-reads linked ones daily (`links` job), committing only tabs with
    zero errors. `server/extract.ts` reads a photo or PDF into rows with
    Claude (through the shared AI engine) when `ANTHROPIC_API_KEY` is set; rows always go back for review.
  - *One drop* (setup in minutes, docs in `scripts/onboarding/`): `components/screens/quick-load.jsx` reads every
    file at once in a worker (`lib/data/read-all.js`), plans them with `lib/data/setup-batch.js` (same checks as
    the review panel; report total lines left out, labor and product mix joined, never a guessed kind) and saves
    each ready one through the same routes (`load-plan.js`). Toast export days are kept in `pos_days` (source
    `toast-export`, `POST /api/inputs/pos-days`, `server/uploads.ts`; a synced day always wins), so the next
    upload is only the new week. With `OWN_DATA_GROUPS=1` sign-up makes the person's own empty restaurant.
- **The agent crew:** `lib/agents/` (pure). `crew.js` holds the 19 roles; each
  subscribes to events and returns *effects*; `policy.js` `authorize()` checks
  every effect (permission level, the one agent a job belongs to, and the
  eleven `NEVER` rules) before `cycle.js` applies it through a store
  (`server/agents/store.ts` on Postgres, `memory-store.js` in the browser
  preview and tests). Agents never start tests, write back, raise autonomy,
  commit data or confirm mappings: a person's accept in `server/agents/service.ts`
  does that, as that person. `tests/crew-scenarios.test.js` grades the crew on
  scenarios; add one when an agent learns something new.
- **AI (Sous):** every AI call goes through `askClaude()` in `server/ai/claude.ts`
  with a `job`; which model does which job is one table, `AI_JOBS` in
  `server/ai/models.ts` (`docs/AI_MODELS.md`: Opus 5.5 for Sous, the brief,
  photos and the Staff coach; Mise's reads `BRAIN_MODEL` `claude-fable-5-2`;
  Sonnet 5.5 for Say it and the crew copilot; Haiku 5.5 for reading a typed
  reply; a cheaper model's failure retries on Opus 5.5; `AI_MODEL_<JOB>` may point a text job at
  OpenAI or Google, which run only with their key and fall back to Claude;
  `tests/ai-eval.test.ts` (all nine jobs; the "AI eval" action runs it with the repo secrets, `AI_EVAL=dry` with no key) decides any move; via `@anthropic-ai/sdk`; structured JSON
  replies; a per-group daily allowance). It is a placeholder that switches on
  with `ANTHROPIC_API_KEY`: with no key, or the provider down, every caller
  falls back to its built-in path, so nothing may depend on AI to work.
  Sous, the AI teammate (`lib/ai/sous.js`, pure; `server/ai/sous.ts`;
  `components/sous.jsx`, opened from the top bar on every page), reads a
  derived room into plain-sentence *facts* and answers, briefs and notices from
  those only. AI-written text must pass `numbersOk()` (no figure the facts
  don't contain) or it is discarded. New things for Sous to know are new facts
  in `sousFacts()`, never numbers in a prompt. Every page has its own Sous
  agent (`lib/ai/agents.js`: a name, a job, the fact topics it leads with and
  its questions), shown above the page by `PageAgent` from the shell, so page
  files stay untouched. Agents hold no data of their own: they all read the
  same facts, which is the shared brain. A new page needs an entry there
  (`tests/sous.test.js` fails without one). `lib/ai/moves.js` holds what an
  agent recommends (`sousMoves()`: one move, its stake with a claim, and an
  act that is only ever a draft, an approval sheet or a screen: agents never
  send, approve or change anything themselves), what the room told it
  (`sousRemember()`, saved under the `sous` action key; `sous.seen` per person
  keeps the strip quiet until an agent has something new) and each area's
  verified track record (`agentRecord()`). `sousLinks()` ties one ingredient
  across pages; its figures keep their own claims and are never summed.
  Sous opens as *the Pass* (`sousBoard()`: tickets in three lanes, Do now /
  Keeping an eye on / Proven, with one ask line), not a chat window: keep it
  a board. Each specialist's expertise is its *line check*
  (`lib/ai/playbook.js`: `lineCheck(page, d)`): the things a consultant in
  that area checks, run on the room, each `found` (with the fix), `clear` or
  `needs` (says what data is missing). Wage rules are tables by state and city
  there (`rulesFor(profile)`, from the room's `state`/`city`); never type a
  pay rate or state a rule for a place with no table, and every rule says it
  is a summary to confirm with payroll. A new skill for an agent is a new
  check, which also becomes a fact and can become its move.
  The *day loop* (`lib/ai/loop.js`, `dayLoop()`) gives Day Captain (Today),
  Floor Captain (Service) and Data Steward (Data pages) their checkups: last
  night against Covercast's day-before call and its last-7-day record, today's
  covers and each service's floor (Service's own `servicePlan`), every decision
  still open (approved but not made, made but not in the data, hand-offs not
  opened, meeting actions due) and the data behind it (stale feeds, missing
  days, typo-looking days). Callers pass the loop's context as `day` (tasks,
  queue hand-offs, open cards, meeting actions, fences; own rooms also their
  series and Covercast). A loop left open (`LOOP_BREAK`) leads the moves;
  staffing advice is held while 7shifts is stale. "What needs me before we
  open?" answers with `openingList()`. Sous talks to
  people who do not want to read: a fact's `say` is one or two short spoken
  sentences and `todo` the one thing to do (an answer shows those first, the
  full record behind "Show me why"); write both for any new fact or check. Sous learns
  by memory, never by retraining (`lib/ai/learn.js`): the room's notebook
  (`sous.notes`, people's own words, read as "You told me" records and shown
  on the moves they bear on; a "never email" note turns an email move into a
  screen), what works here (`sousLearned()` from proofs, the `sous.learn` log
  of moves acted on and what was set aside; `rankMoves()` puts proven kinds
  first and never reorders anything urgent) and the person (`sous.me`: what
  they ask about orders the questions offered). The nightly `sous` job notifies
  what it noticed and pre-writes briefs. `tests/sous.test.js` and
  `tests/sous.test.ts` cover it; `tests/helpers/fake-claude.ts` stands in for
  the API.
- **Conversations** (`docs/CONVERSATIONS.md`): Sous talks a decision through
  per area (`lib/ai/converse.js`, one consultant per area in
  `lib/ai/consult/`, written to `contract.js`): diagnose from the records, at
  most three questions with quick answers, choices with honest tradeoffs and
  claims, a draft, sheet or screen, then a follow-up from the data. It is
  complete with no AI; the AI only re-words a turn or reads a typed reply as
  an offered answer, and is discarded when a figure, name or choice is not in
  the records. The thread is per person in `sous.thread`, written only by
  `POST /api/sous/converse`; supplier quotes stay in it, never in invoices. A
  new area is a consultant plus its messages in `tests/consult-route.test.js`.
- **Consultant agents that learn:** each lever's consultant keeps a casebook
  (`lib/ai/casebook.js`, contract in `docs/CONSULTANTS.md`): every call it made
  (`sous.calls`), every call that went to a test as an outcome record, its
  record (counts before rates), its aim (measured vs estimated), a lesson per
  ending and the authority level it has *earned* per room. A person grants the
  working level (`autonomy`, never above earned; the server refuses a raise),
  a guardrail breach drops it to Recommends for 90 days, and no agent raises
  its own. Shown on Consultants (a Settings tab, next to Autonomy); System reads the same levels.
  Never say a consultant beats rules or a person before `LIFT_RESULTS`.
- **Restaurants like yours** (`docs/NETWORK.md`): every call is one standard
  decision record (`lib/ai/record.js`; money as a share of weekly sales).
  Only when a real group's owner says yes (`network.share`) does Mise's pass
  pool its `shareable()` records (`server/network.ts`, `snapshots` kind
  `network.records`); never a sample group, never a name, dish, dollar or a
  price-setting lever's record. `lib/ai/network.js` `playbook()` shows nothing
  below `NETWORK` and needs 3 similar restaurants per lever; results elsewhere
  are never this room's dollars.
- **The brain** (`docs/BRAIN.md`): every call is a decision record, every tap
  teaches it, and nothing counts until the data shows it. Taps go in
  `brain.signals` (`lib/ai/signals.js`; counts only, never pooled). Done or
  not (`lib/ai/evidence.js`) only reads what `verifyTasks` left; a change the
  data does not show is never a held result (`record.js` `exec`, `notMade()`).
  Moves are ordered in one place, `brainRank()` in `lib/ai/brain.js`, after
  `rankMoves`: kind of place (`lib/ai/formats.js`, saved as `brain.format` and
  put on the profile by `server/dataset.ts`), then taps, then the learned
  ranking (`lib/ai/ranker.js`) only while it beats the rules on calls it has
  not seen; nothing urgent ever moves. The alternating-day test
  (`lib/data/switchback.js`, `switchback-room.js`, plans in `brain.switchback`)
  is shown as Causal; once a plan finishes, `bookSwitchbacks()` in
  `server/proof.ts` closes it as a test window (method `switchback`, same
  guardrails, cautious end) and only a verified one bills. Its pace and unit
  price are frozen on the plan when saved. The standard POS day is `lib/data/pos/` (names only in `people`;
  call `withoutPeople()` before anything is shared). The training export
  (`lib/ai/training.js`) returns counts, never examples, from a route. The
  verified record and the GM bonus (`lib/data/verified-record.js`,
  `gm-bonus.js`) read verified test windows only; the bonus is a suggestion
  the owner sets (`brain.bonus`) and pays themselves. Routes: `/api/brain`,
  `/api/brain/training`, `/api/brain/verified`, `/api/brain/clients`
  (`server/brain.ts`, read-only). `tests/brain.test.ts`.
  Learning is joined in `lib/ai/learning.js` and ordered once by
  `orderMoves()` (`lib/ai/room-moves.js`, browser and server): a real group's
  measured results (`outcomes.js`, from 3 clear reads) rank before the learned
  ranking, with overlapping tests' credit split for learning only
  (`overlap.js`; booked, billed and Proof figures never change); effect sizes
  are Modeled shares (`effects.js`); a person's edits (`brain.edits`, one-tap
  reason, never pooled, never a price) set where a call starts; each lever
  move proposes its test (`test-plan.js`, alternating days by default, a
  person starts it); a second choice is only ever offered (`explore.js`,
  `brain.explore`, never urgent or a price, never reorders). With no real
  windows, edits or logs every order and figure is byte-for-byte unchanged.
  New models run in shadow and on a golden set, and are never served on
  Simulated evidence (`lib/ai/train/shadow.js`, `golden.js`, `honesty.js`,
  real pools only). `lib/data/detail.js` (pure) reads the stored rows by hour and
  service; `server/brain-detail.ts` loads a real room's latest revision for Mise
  and Sous (never a sample; role-scoped with `scopeFacts`).
- **Mise, the restaurant's brain** (`docs/MISE.md`): an always-on system
  built into the platform, never a page. `lib/ai/understanding.js` (pure) knows
  the room at five levels (industry, group, location, management, team), each
  thing with its source, plus what it doesn't know and what would teach it
  most (`smarter`), and becomes Sous facts (`know:*`). `lib/ai/mise.js` (pure)
  is the decision loop: before (`callBrief`: how, record, last time, who does
  it, how we'll know), during and after (`testReads`). `withMise()` attaches the
  brief to every move, so it shows on each page's agent strip (`MiseLine`) and
  on the Pass (`MiseBrief`, `MiseTest`) from `components/mise.jsx`; add Mise to
  a new surface there, not as a page. `server/ai/mise.ts` `thinkMise()` runs
  with no one looking: the nightly `mise` job, after `sync`/`links`/`proof`/
  `reverify`, and after an input is saved or undone (`after()` in the route).
  It keeps `mise.state` per room, notifies `mise.learned` once per test that
  closed, and with a key re-writes the brain model's read (figure-checked,
  cached by hash), shown on Consultants (a Settings tab). Nothing about Mise
  goes on the Proof page; *How We Work* (`how`, at the foot of the menu)
  explains Mise, Covercast, Sous and the consultants in plain, careful words
  (no models, thresholds or formulas; no promises), with each consultant's
  record and Covercast's accuracy computed from the room in view.
- **Network layer** (`docs/NETWORK_LAYER.md`): every POS lands in the
  canonical day (`lib/data/pos/index.js`), rooms pool a *pattern* (shares and
  indexes of their own average, `lib/ai/patterns.js`) beside their records,
  and models learn across restaurants (`network-prior.js`, `network-ranker.js`,
  trained by the `train` job through `lib/ai/train/`). All pooled state goes
  through `server/network-layer.ts` (`NetworkStore` over snapshot kinds
  `network.records`, `network.patterns`, `network.models`; `pooling()` is the
  one consent and sample check; a no removes all three). Nothing is pooled but
  patterns and records, each through its reject-never-trim validator; never a
  name, dollar, price, date finer than a month or a price-setting lever.
  Floors: `NETWORK` 20/5 pool-wide, `K_ANON` 5/3 per cell, `BENCH_MIN` 10/3,
  `PROMOTE_MIN` 10/3 held out, never below 3, and the viewer's own group never
  counts. A model is used only once promoted and only when its gate passes;
  with none the forecast and the move order are byte-for-byte unchanged.
  Anything from `tests/helpers/synthetic-network.js` is Simulated, never shown
  as real (routes refuse it) and never imported by app code. Industry data
  (`lib/data/industry/`) is per group, never pooled, from a feed with a key or
  the `industry.entries` action key; never typed from memory.
- **Forecasting (Covercast):** `lib/data/forecast/` (pure) forecasts covers and
  sales by day, week, service, hour and 15 minutes, with a measured 80% range;
  `server/forecast.ts` + `GET /api/forecast?room=`. Pages that show a forecast
  or "forecast need" read it from here, never their own average. Hand-entered
  signals use the `forecast.signals` action key; feeds (weather, events,
  reservations) live in `server/forecast-feeds.ts` and switch on with a key.
  `tests/forecast.test.ts` checks it beats the usual-night method on the
  sample; `node scripts/covercast-report.mjs` prints the full accuracy report.
  The model is picked per task (`select.js`: day, service, slot, prep; V1,
  V2 = V1 + gradient-boosted trees from `gbm.js`, each method alone): picked
  on the first half of the scored window, used only if it holds up on the
  second, else V1. Sellouts and turned-away guests (`forecast.signals`
  `capacity`) feed demand. `live.js` forecasts the rest of a shift from the
  host's counts (`forecast.live`); `decisions.js` sizes staffing and prep by
  cost and keeps the pilot ledger (`forecast.decisions`). Backtest savings are
  Simulated; only logged outcomes are Observed. Before anything learns,
  `covercastRoom` leaves a room's bad days out (`lib/data/day-quality.js`,
  never sample days), then its self-check (`lib/data/forecast/tune.js`:
  scorecard, miss cost, range calibration, regime) may correct a kind of
  night, widen the range or relearn after a change of level, each only past
  its own floor; Mise keeps it in `mise.state.covercast`.
- **The demand layer** (marketing that runs the operation, `lib/data/demand.js`,
  pure): `demandMap()` marks every open service hour of the usual week rush,
  steady or lull from the room's own seatings (`d.tables`); `shiftMove()` moves
  guests out of a rush into the hour next to it, `fillMove()` fills the
  quietest stretch with one offer from `dealPicks()`. Never an offer in a rush
  hour, never a dish whose supplier cost is rising, never past the room's
  usual for those hours, never sent by Coversight. They are the Tables
  specialist's line checks (`demandChecks`), so they reach Sous, the Pass and
  the test plan (matched weeks) with no page of their own; the Tables page
  shows them in "Shape when guests come". Not a lever: no new page.
  `tests/demand.test.js`.
- **Running the day** (Ramidu, 2026-12-18; no pages of their own, `components/screens/ops.jsx`):
  what is on the shelf now (`lib/data/stock-now.js`, `d.stock`: the last count worked
  forward, Modeled, order drafts never sent, `stock.order`) on Food & drink used; the
  dish-by-dish prep list (`lib/data/page/prep.js`, shapes Covercast's `prepDays`, never
  re-forecasts, `prep.done`) on Kitchen speed; next week's built schedule
  (`lib/data/page/roster.js`, servers sized to Covercast's need and filled from the team,
  wage rules from `rulesFor()`, only edits and the approval saved in `labour.roster`,
  exported for 7shifts) on Labor; the P&L so far (`lib/data/pnl-now.js`, a running read,
  never booked; a missing leg is null) as Today's "Kept so far today" tile and Month-end
  books' "This week so far" row. `tests/ops-four.test.js`.
- **Roles:** `lib/auth/roles.js` is the one list (owner, admin, regional, gm,
  floor, accountant) and what each may do; `can(role, permission)` refuses
  anything it does not name. Check a role with `can()` on the server and in
  screens, never with a hand-written list of role names. `tests/roles.test.ts`.
- **Groups and people:** `server/team.ts`. A person can belong to several
  groups; the `cv-org` cookie picks the one in view (`viewerFor` only honours
  it for their own memberships). Invite tokens are stored hashed. Never
  hardcode the sample's room ids in model or screens: derive from `ds.rooms`.
- **Billing:** `lib/data/billing.js` (pure, cents) builds an invoice from
  verified test windows only (accrued per day while verified; credits for days
  billed after a later reversal). `server/billing.ts` drafts monthly, finalizes
  only after the accountant approves that month's package. Finalizing never
  waits on Stripe: delivery (`deliverInvoice`) runs only when
  `STRIPE_SECRET_KEY` is set, resumes from `delivery_progress`, sends an
  Idempotency-Key per call, and retries with backoff after every job run.
  Sample groups are never sent. Only a result with a comparison bills
  (`billable()`: `diff_in_diff`, `guest_adjusted`, `switchback`); a lever with
  no matched comparison is read against its guests (`guestFit` in
  `lib/data/readers.js`, frozen at the start, cautious end of the slope), and
  before/after is shown, never billed. Each change to a result is a locked
  version in `test_results` (`server/results.ts` `recordResult`; a trigger
  refuses UPDATE): write a new version, never edit one. The first `SHADOW_DAYS` (30) from a
  group's first data are a free shadow month: no subscription or fee day.
- **Notifications:** `server/notify.ts` `notify()` for anything an operator
  should hear about (dedupe key per event); email goes through the outbox and
  Resend only when `RESEND_API_KEY` + `MAIL_FROM` are set, else it's kept as
  skipped. Never email a sample guest.
- **Sign-in** (`docs/SIGN_IN.md`): one flow in `components/auth/` for `/login`,
  `/join/<token>` and `/reset-password`; every rule lives in `server/auth.ts`
  and holds when the API is called directly. No page of the platform is served
  without a session cookie (`proxy.ts`, `lib/auth/gate.js`; a new public page must be listed there). Codes and reset links go by
  account mail (`server/account-mail.ts`), never a group's outbox. A code is
  never sent to or accepted for an unverified existing account (Better Auth
  would strip its password): password first, then confirm the email. Google
  links only from a signed-in account. Addressed invites are accepted only by
  that verified address. Shared-device sessions, shared rate limits and the
  account security log live in `verifications` (`server/auth-store.ts`), so
  Stage 1 had no migration. Enterprise sign-in (same doc; migration `0018`)
  adds two-step (authenticator + backup codes), passkeys, a group's company
  sign-in (OIDC/SAML on a DNS-proved domain, set up only through
  `server/company-sso.ts`, secrets sealed with `CREDENTIALS_KEY`), group rules
  (`org_security`) and the `security_events` log. `gateFor()` in
  `server/security.ts` is the one place that decides what a session still
  owes; `viewerFor` runs it on every request, so a new route gets it for free.
  Never add a way in that skips it. A sensitive change (billing, approvals,
  team, exports, deleting data, Toast, sign-in rules) calls `stepUp()` from
  `server/step-up.ts` (a sign-in or confirm in the last 30 minutes, logged);
  writes from another site are refused by `proxy.ts` (`lib/auth/origin.js`). A group's identity provider adds and
  removes people through `/api/scim/v2` with the group's own secret
  (`server/scim.ts` holds every rule on what it may do: its proved domain only,
  never an owner, never an unproved account). `tests/enterprise-sign-in.test.ts`,
  `tests/provisioning.test.ts` (set `PG_FRESH_URL` to run either on a real Postgres).
- **Secrets:** `DATABASE_URL`, `BETTER_AUTH_SECRET`, `CREDENTIALS_KEY`,
  `CRON_SECRET`, `RESEND_API_KEY`, `STRIPE_SECRET_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ELEVENLABS_API_KEY`, `DEEPGRAM_API_KEY`, `GOOGLE_CLIENT_SECRET`, `BLS_API_KEY`, `FRED_API_KEY`, `SQUARE_APPLICATION_SECRET`, `CLOVER_APP_SECRET` live in Vercel env only. Never log, return or export them, or
  a Toast client secret, a POS token or the Toast export key.

`pnpm check` = typecheck + tests + build. Run it before pushing.


<!-- COVERSIGHT_CLAUDE_KIT_BEGIN -->
## Coversight: always-on quality standards

Use the `.claude/skills/coversight-ux-pipeline/SKILL.md` workflow for user-facing UI/UX changes, audits, or design-system work. Read `docs/COVERSIGHT_DESIGN_SYSTEM.md` and `docs/QUALITY_SCORECARD.md` first. The repository's actual running code, data contracts and existing tests take precedence over any assumptions in this kit.

**Product job:** Coversight is a restaurant operations decision system, not a generic marketing site or a decorative analytics dashboard. Each page should quickly communicate what is happening, why it matters financially, what decision to make, and how to verify its effect. Optimize for an owner/GM/restaurant operator with limited time and high task urgency.

**Never break these rules:**
- Preserve working integrations, calculations, APIs, routing, authentication, permissions, persisted data, accessibility, and tests while redesigning. Do not delete functionality to simplify a screenshot.
- Never fabricate live restaurant data, verified savings, confidence intervals, test results, or business outcomes. Clearly label demo, manually entered, forecast, and verified values.
- Start with an inventory and baseline audit of the **actual** repository and rendered application. Do not assume a page/feature exists based on this file.
- Reduce scanning/clicking/scrolling without hiding decisions or safety constraints. Favor a primary decision/CTA and clear disclosure of supporting reasoning.
- Use the existing brand system as authority. Cream + persimmon is a visual direction, not permission to invent authoritative brand tokens or change established colors without evidence.
- Respect keyboard use, focus, contrast, touch targets, responsive widths, reduced-motion preferences, and loading/empty/error states.
- For changes to a page, test in a real browser with Playwright CLI at representative desktop and mobile sizes, use screenshots, and retest after fixing failures. Run appropriate repo tests/build checks when available.
- Do not run destructive database commands, migrate production data, reveal secrets, deploy, merge, force-push, or push to remote without explicit user approval. Keep secrets out of screenshots and reports.
- Finish each task with a small, evidence-based scorecard and specify what is untested, unfinished, or blocked.

**Page focus:** Today = a minimal action-first daily command hub; Service = in-shift staffing/coverage decision support; Labor = forecast vs staffing planning with sensible minimums; Data Inputs = accurate, low-friction manual/import entries and trust states. These are product intentions, not assertions about the repo's current implementation.
<!-- COVERSIGHT_CLAUDE_KIT_END -->

