# Storage

How Coversight stores a restaurant's data, how long it keeps it, what the owner
can take with them, and how to restore it. The plan this follows is the SKC
spec's Position 1 to 4 (`/mnt/project-files/reference/SKC-full-layout.html`):
small data, hard correctness.

## The shape

Truth flows one way. Each layer can be rebuilt from the one above it; nothing
rebuilds the results.

| Layer | What it holds | Tables | Rebuilt from |
|---|---|---|---|
| Original | What a POS, 7shifts, a linked sheet or an upload sent, without guest and staff contact details (`lib/data/privacy.js`, `docs/PRIVACY.md`), gzip-compressed, fingerprinted. Never edited after that. | `raw_payloads` | Nothing: it is the record |
| Standard | Checks, lines, payments and shifts (worked and scheduled) per business day by revision, whole cents, people as references; invoice and count lines per entry | `std_days`, `std_checks`, `std_lines`, `std_payments`, `std_shifts`, `std_invoice_lines`, `std_count_lines` | Original (`server/recompute.ts`) |
| Ingest log | Every pull, upload and recompute: lane, days, counts, what was refused | `ingest_runs` | Nothing |
| Model input | The seed-shaped data `lib/data/model.js` reads | `room_data`, `inputs`, `daily_days` | Standard and people's entries |
| Results | Tests, checkpoints, tasks, invoices, decisions | `test_windows`, `test_results` (locked versions), `checkpoints`, `tasks`, `invoices`, `actions` | Nothing: append-only, versioned |

Rules:

- Every figure is computed by the same reader in the browser and on the server
  (CLAUDE.md, Backend). A lane never computes a figure its own way.
- Every row carries `org_id`, and every read filters on it. A group's rows never
  join another group's. The only pooled data is the network layer's
  de-identified records and patterns (`docs/NETWORK_LAYER.md`).
- Money is whole cents in the standard layer.
- A provider's late correction is a new revision, never an overwrite.
- No contact details: a guest's name, email, phone, address or card digits and
  a staff member's email or phone are dropped on arrival (`docs/PRIVACY.md`).
- Nothing is invented: until a feed or a person's entry arrives, a table stays
  empty and the page says so.

## How data comes in

| Lane | Original kept | Standard rows | Code |
|---|---|---|---|
| Toast API (nightly `sync`) | orders and time entries per day, reference lists per run | each day, by revision | `server/pos-sync.ts` → `server/storage.ts` |
| 7shifts (nightly `schedules`) | published shifts per day, yesterday and the week ahead | scheduled shifts, by revision | `server/sevenshifts.ts` `pullSchedules()` |
| Deliveries, invoices, counts typed or imported on the Data page | the entry itself (`inputs`) | lines per entry, after every save, undo or reset | `server/events.ts` → `syncLines()` |
| Toast export files (uploaded, or the nightly export folder) | each day's rows as read, with the room's time zone | each day, by revision (`lib/data/pos/toast-export.js`; replayed by `recompute` like a synced day) | `server/uploads.ts`, `server/pos-feeds.ts` → `storeExportDay()` |
| Other POS files | not yet (read in the browser) | not yet | see Still to do |

A revision: when a re-pull of a day reads differently (a late void, an
adjusted tip), it is stored as revision n+1 and revision n stays readable.
The same content again writes nothing. A closed test window records
`calc_version` and `data_revisions` (each `source:day` it read and its
revision), so its result can be rebuilt exactly.

The standard rows are written beside the existing path: every figure on every
page is still computed from `pos_days` and `inputs` exactly as before. Moving
the readers onto the standard rows is a later step, one reader at a time,
each proved equal first (`tests/standard.test.js` already proves the round trip
for Toast, Clover, Lightspeed, Revel and SpotOn days).

## Recompute and replay

`recompute` (weekly, Sundays, and Run now) rebuilds every stored Toast day from
what Toast sent and compares it with what is stored. It reports days that
replay the same, days that differ and days that cannot be rebuilt, and writes
nothing unless asked to apply (then a differing day becomes a new revision).
It never changes a booked result. `tests/storage.test.ts` runs a sync and a
replay end to end.

## What the stored data is for

`server/storage-reads.ts`, served one location at a time by `GET /api/storage?room=`
(owner, admin, regional, GM: permission `data.history`). Read-only and Observed:
each is what the sources sent, never an estimate. No page shows them yet; a page
that does reads them from here.

- **Supplier prices over time.** Every invoice line ever entered (an undone
  entry's too: a price paid is a price paid; the same line twice counts once),
  per item, vendor and unit. An item whose latest price is 3% or more above the
  first one in the last 180 days is flagged (`PRICE_RISE`).
- **Hours scheduled beside hours worked.** 7shifts' published hours next to the
  clock-ins, per business day, room totals only (no person, no wage). Only days
  with both sides are compared; a missing side is named, never read as zero.
- **Late corrections.** Days a source changed after first sending them (a late
  void, an adjusted tip), with the change in each total.
- **Feed health.** Days held per source and the newest, the last run of each
  lane, runs that refused something (reasons only), and sources more than two
  days behind.

**The brain reads them too.** `server/brain-detail.ts` reads the same rows
(latest revision, the group's own) for Mise's nightly pass and Sous's facts:
lunch and dinner read apart, the forecast scored by service, staffing priced by
the hour, approved staffing changes checked against the clock-ins and days the
rows question. Evidence and checks only, never a page figure; never a sample
group (docs/BRAIN.md, "The detailed rows").

These are what make the next steps possible: supplier creep caught from the
invoices themselves, labor plans checked against what happened, a figure that
moved explained by the correction behind it, and a longer, clean history for
Covercast and Proof.

## How long things are kept

The one list is `lib/data/storage-policy.js` (`STORAGE`, `KEEP`).
`tests/storage-policy.test.ts` fails when a table that holds a group's rows has
no entry, or a limit there drifts from the code that enforces it.

- A restaurant's original data and the standard rows read from it: **7 years**
  (Ramidu, 2026-12-04), so a billed result can be rebuilt for an audit.
- `pos_days`: 371 days (Toast sync), until the standard tables replace it as the
  history.
- `daily_days`: 731 days.
- Save keys and finished outbox events: 30 days. "Try the sample" guests and
  their copies: 30 days.
- Everything else: as long as the group exists. Deleting the group (owner,
  Settings > Your data) removes every row in one statement (cascade).

## The owner's export

`GET /api/export` (owner only), format `coversight-export/v5`: every table the
policy marks `all` or `some`, read in one repeatable-read transaction. Never in
it: passwords, sessions, invite tokens, connection secrets and account ids,
company sign-in set-up, IP addresses, other people's personal rows, the
network's model copy. `STORAGE[table].why` says what each leaves out and why.

The standard rows are too many for one file (a year of one location is close
to a million lines), so the owner downloads them a table at a time:
`GET /api/storage/download?table=std_lines&room=&from=&to=`, a streamed CSV,
people as references only (never the name directory or a payload as sent),
every cell through `safeCell`.

## Backups and restore

The database is Neon Postgres. Neon keeps a point-in-time history of every
change for the project's history retention window (set per plan, in the Neon
console under the project's Settings). That is the first backup. The second is the
nightly locked copy outside Neon (`docs/GOVERNANCE.md`), on once its settings are in
Vercel; `docs/release/RUNBOOK.md` "The nightly copy" says how to put it back.

Target, from the SKC spec: lose at most 15 minutes of data (RPO), be back within
4 hours (RTO).

### Runbook: restore after a bad write or a bad deploy

1. Stop writers. In Vercel, pause the cron jobs (or remove `CRON_SECRET` from
   production for the duration) so the nightly jobs don't write on top.
2. Find the moment. From `job_runs`, `audit_log` or the deploy time, pick the
   last good time (UTC).
3. Restore to a branch, never over production first. In the Neon console:
   Branches > Create branch > from production at that time. This is
   read-and-check space; production is untouched.
4. Check the branch. Point a local run at it (`DATABASE_URL=<branch url>
   pnpm dev`, never committed) and compare the groups that matter: row counts
   per table, the latest `test_windows`, `invoices` and `inputs`.
5. Choose. Either copy the affected group's rows back from the branch (one
   group went wrong), or use Neon's branch restore to reset production to that
   time (everything went wrong). The second loses every write after that time:
   list them from `audit_log` first.
6. Restart writers, run `sync` and `detection` from System, and note what
   happened in `docs/release/RELEASE_RECORD.md`.

### Rehearsal

Once a quarter, on a Neon branch made for it: restore to an hour ago, run the
checks in step 4, time it. Needs a database that is not production.

`tests/staging-month-end.test.ts` is the check to run, in two phases:
`STAGING_PHASE=scenario` closes a month for two restaurants on a scratch
database (issue found, action done on Today, test verified, books entered,
approved, invoice final, then a corrected Toast record), marks a named restore
point and writes the expected state to a manifest; it then damages both groups.
After restoring to that point, `STAGING_PHASE=verify` against the restored
database compares every test, checkpoint, locked result, invoice, task and
history line with the manifest.

**2026-12-18 rehearsal (local staging Postgres 16, not Neon).** Base backup
(`pg_basebackup`), WAL archived, scenario run, restore point
`month_end_closed`, damage written after it (an invoice set back to draft, a
test reversed, a group's tasks deleted). Point-in-time recovery to the named
point replayed in under a second and the verify phase passed: both groups'
records, savings evidence and final invoices ($359.70 and $355.42; reconciled
$71.31 and $42.79, the second capped at its books) came back, and nothing
written after the point survived. Signed in as each owner on the restored
database, Today, This week (stored plan item), Billing and Tests read the same
states. Still to do: the same rehearsal on a Neon branch (branch restore is a
different mechanism), and a live restaurant's month-end with real books.

## Still to do

- **The migration.** `0020` adds the tables above and two nullable columns on
  `test_windows`; nothing existing changes. It applies only with Ramidu's
  go-ahead (Preview shares the production database).
- **Other POS files into the standard layer**: Toast export days (uploaded or
  nightly) are kept as originals and standard rows; files from other POS systems
  are still read in the browser only.
- **13 months of Toast history** instead of 13 weeks: the storage holds it, but
  the summaries every page reads would then cover more weeks, so it needs a
  figures review first.
- **Readers on the standard rows**, one at a time, each proved equal.
- **Show the four reads on the pages they belong to** (Supplier prices, Labor,
  Data), each with its claim.
- **First restaurant**: connect Toast read-only, let two weeks land, compare
  `std_days.totals` per day with Toast's own Sales Summary (net sales, tax,
  tips, guests, labor hours) before any figure is shown to the owner.
- **Restore rehearsal** on a Neon branch that is not production.
