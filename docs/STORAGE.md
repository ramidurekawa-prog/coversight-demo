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
| Original | Exactly what a POS, 7shifts, a linked sheet or an upload sent. Never edited. | `raw_payloads` (step 2) | Nothing: it is the record |
| Standard | Checks, lines, payments, labor shifts, invoice lines and count lines, typed, whole cents, each row pointing at its original and carrying a revision | step 2 tables; `pos_days` today | Original |
| Model input | The seed-shaped data `lib/data/model.js` reads | `room_data`, `inputs`, `daily_days` | Standard and people's entries |
| Results | Tests, checkpoints, tasks, invoices, decisions | `test_windows`, `checkpoints`, `tasks`, `invoices`, `actions` | Nothing: append-only, versioned |

Rules:

- Every figure is computed by the same reader in the browser and on the server
  (CLAUDE.md, Backend). A lane never computes a figure its own way.
- Every row carries `org_id`, and every read filters on it. A group's rows never
  join another group's. The only pooled data is the network layer's
  de-identified records and patterns (`docs/NETWORK_LAYER.md`).
- Money is whole cents in the standard layer.
- A provider's late correction is a new revision, never an overwrite.
- Nothing is invented: until a feed or a person's entry arrives, a table stays
  empty and the page says so.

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

`GET /api/export` (owner only), format `coversight-export/v3`: every table the
policy marks `all` or `some`, read in one repeatable-read transaction. Never in
it: passwords, sessions, invite tokens, connection secrets and account ids,
company sign-in set-up, IP addresses, other people's personal rows, the
network's model copy. `STORAGE[table].why` says what each leaves out and why.

## Backups and restore

The database is Neon Postgres. Neon keeps a point-in-time history of every
change for the project's history retention window (set per plan, in the Neon
console under the project's Settings). That is the backup; there is no second
copy yet.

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
checks in step 4, time it. Needs a database that is not production (the
Preview branch Ramidu is making); not done yet.
