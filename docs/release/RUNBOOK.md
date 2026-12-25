# Operator runbook

What to do when the health summary raises an alert. Everything here is drawn
from what the code does today; where the code has no safe button, this says so
instead of inventing one. `tests/ops-health.test.ts` fails when an alert has no
section here or a figure quoted below stops matching the code.

## Where the alerts come from

`GET /api/system/health` (`server/ops-health.ts`, `opsHealth()`), signed in as
an owner or admin of the group (the `group.manage` permission). It answers for
the group in view only and is read-only. It returns counts, ages in
milliseconds, job names, room ids and yes/no values: never an error message,
an email address, a subject, an amount, a Stripe id, what a job found, or a
key. The `alerts` list holds the ids below.

It is shown at the top of System (Settings, On its own) to an owner or admin:
one status line, each alert that is on with its safe action in one line, and
the job queue by plain name (`lib/ops/health.js` holds the words;
`tests/system-health.test.jsx` keeps them level with this runbook). A Run now
is drawn there only under an alert whose Safe paragraph below gives it, never
for `billing`, `cleanup` or `train`, and never while `invoices.provider` is
true and `invoices.pending.count` is above zero. The older jobs list on System
(demo tools on) still offers Run now for every job but `cleanup`.

Where the detail behind a count lives, for the same owner or admin:

| To see | Open |
|---|---|
| What a job run found or why it failed | System, the jobs list (`GET /api/jobs`) |
| An email's status and the provider's error | System, the outbox (`GET /api/outbox`) |
| An invoice's delivery state and error | Billing (`GET /api/billing`) |
| A feed's state and what fixes it | Sources |
| Whether the database answers at all | `GET /api/health` (public, says only yes or no) |

### A sample group

A sample group (the Rosewood copy every account and "try the sample" visitor
gets) is reported differently, so nothing in it reads as a live fault:

- **Feeds** are not reported. The sample's stale feed is part of the sample.
- **Invoice delivery** is not reported. A sample group's invoice is never sent
  to Stripe, however its row came to be queued.
- A job the schedule runs only for real groups (the crew, the week in review,
  trends, All rooms, Sous, Mise, industry data, meeting reminders) is never
  called late for it.
- Events, the jobs that do run for it, and mail are real and are reported.

The answer's `held` field says which parts were left out and why.

## Who owns what

| Area | Owner |
|---|---|
| The code, the alerts, this runbook | Engineering |
| Production data, deploys, migrations, environment variables, anything that moves money (Stripe delivery, real invoices) | Ramidu, and only with his explicit go-ahead |
| A group's own buttons (Run now, Retry on Billing, uploads, re-connecting Toast) | That group's owner or admin, in their own group |

**Never without Ramidu's go-ahead:** a query that changes the production
database, a deploy or redeploy, a migration, setting or changing an environment
variable, sending or re-sending an invoice to Stripe, merging to `main`. A
Vercel Preview link reads and writes the production database, so it is
production for every purpose in this runbook.

"Run now" below means the button on System (`POST /api/jobs`): an owner or
admin runs one job for their own group, at most 12 times a minute. It cannot
run `cleanup` or `train`. When it finishes, a Run now also works that group's
waiting events and due invoice deliveries, and sends email that is due (queued
email is sent for every group, not only this one).

**Run now can send invoices.** Every Run now, whatever the job, ends by
sending that group's due deliveries to Stripe (`runJob` in `server/jobs.ts`
ends with `deliverInvoices`). It sends when Stripe is connected
(`invoices.provider` true) and the group has a final invoice whose delivery is
pending and whose time has come: one never tried yet, or one whose retry wait
is over. `invoices.pending.count` counts every pending delivery, including
those still inside a retry wait, and the summary does not say which are due,
so any count above zero is treated as "this Run now may send". A stopped
delivery (`invoices.stopped`) is not sent by a Run now. For a sample group
`invoices` is null and nothing is ever sent. So before a Run now on a real
group, read those two fields; if both say it would send, the Run now is a
money action and needs Ramidu's go-ahead first.

## Alerts

### `events.dead`

**Means.** A save (an entry, an import, an undo or a reset) was stored, but the
work that follows it gave up after 5 tries: dropping kept forecasts and Mise
re-reading the group. The saved data itself is safe and in use; what may be
out of date is Mise's read of the group. A dead event stays on record until a
person deals with it; the cleanup job never removes it.

**Check.** `events.dead` and `events.oldestDeadAgeMs` in the summary. Then the
last `mise` run on System: if it ran and finished after the dead event's age,
the group has already been re-read by the nightly run and nothing is behind.

**Safe.** Run now `mise` for the group. It does the same re-read the event
would have done. Any Run now also picks up events that are still waiting.
First read `invoices.provider` and
`invoices.pending.count` in the summary: with the provider on and the count
above zero, the Run now also sends that group's due deliveries to Stripe when
it finishes. That is money and needs Ramidu’s go-ahead before it is pressed.
With the count at zero it sends nothing to Stripe.

**Needs Ramidu’s go-ahead.** Clearing or replaying the dead event itself.
There is no button for it: replay is setting the row's `status` back to
`pending` in the `events` table, which is a change to production data. Until
that is done the alert stays on.

### `events.waiting`

**Means.** Follow-up work after a save has been waiting more than 106 minutes,
which is longer than every retry and every lease would take. Events are worked
right after the save and again on every job run, so this means nothing has
been draining them: no job has run for the group since.

**Check.** `events.waiting` and `events.oldestWaitingAgeMs`. Then `jobs` in
the same answer: `scheduler` false or anything in `overdue` is the cause.

**Safe.** Run now any job for the group (for example `detection`). Every Run
now works the group's waiting events when it finishes. First read `invoices.provider` and
`invoices.pending.count` in the summary: with the provider on and the count
above zero, the Run now also sends that group's due deliveries to Stripe when
it finishes. That is money and needs Ramidu’s go-ahead before it is pressed.
With the count at zero it sends nothing to Stripe.

**Needs Ramidu’s go-ahead.** Anything that fixes the scheduler itself (see
`jobs.overdue`), and any change to rows in the `events` table.

### `jobs.failed`

**Means.** The most recent run of a job, for this group or for every group at
once (`cleanup`, `train`), ended as failed. For the Toast sync that includes
Toast refusing the connection; the group is also told "Toast sync stopped" in
the bell, and figures stay on the last data that came in.

**Check.** `jobs.failed` lists the job names and how long ago each ended. The
reason is in that run's detail on System, for the owner or admin of the group.
A failed `sync`: open the Toast connection page.

**Safe.** Run now the same job once the cause is fixed; a good run replaces
the failed one as the latest and the alert clears. Re-running is built to be
safe: detection replaces its snapshots, a notification is sent once per event
and a test window closes once. First read `invoices.provider` and
`invoices.pending.count` in the summary: with the provider on and the count
above zero, the Run now also sends that group's due deliveries to Stripe when
it finishes. That is money and needs Ramidu’s go-ahead before it is pressed.
With the count at zero it sends nothing to Stripe.

**Needs Ramidu’s go-ahead.** A failed `billing` run (it drafts invoices: money),
a failed `cleanup` or `train` (they cover every group and cannot be run from
System), and anything that needs a code change, a deploy or a key.

### `jobs.unfinished`

**Means.** A run started and never recorded an end, and it is older than the
5 minutes a job route is allowed. The server was cut off mid-run. What it had
already written stays written; the rest did not happen.

**Check.** `jobs.unfinished` lists the job names and how long ago each
started. On System the run shows with no finish time.

**Safe.** Run now the same job. A later run that finishes becomes the latest
and the alert clears. If it is cut off again the job is too slow for the
limit, which is an engineering fix, not something to retry in a loop.
First read `invoices.provider` and
`invoices.pending.count` in the summary: with the provider on and the count
above zero, the Run now also sends that group's due deliveries to Stripe when
it finishes. That is money and needs Ramidu’s go-ahead before it is pressed.
With the count at zero it sends nothing to Stripe.

**Needs Ramidu’s go-ahead.** The same as `jobs.failed`: billing, the two
all-group jobs, and anything touching the unfinished row itself.

### `jobs.overdue`

**Means.** A scheduled time passed 65 minutes ago or more (the hour the
scheduler may be late plus one full run) and no run of that job has started
for the group since. For the 65 minutes after a newer scheduled time, while
that one cannot be judged yet, the time before it is: a job that has not run
for days is reported late the whole day through. A job is only judged if the group, its Toast connection
(for `sync`) or its first linked sheet (for `links`) existed at that time.
Jobs with no schedule of their own (`live`, `industry`, `train`) are never
judged.

**Check.** `jobs.scheduler` in the summary: false means `CRON_SECRET` is not
set, so the cron address answers "not configured" and nothing scheduled runs
at all. If true, look at the cron entries in `vercel.json` and the host's
cron log for that path: the cron answers 207 when some group's run failed and
401 when the secret does not match. If every job is late for every group, it
is the scheduler; if one job is late for one group, that group's run was
skipped or cut off.

**Safe.** Run now the late job for the group. It records a run after the
missed time, which clears the alert, and also works that group's waiting
events and due invoice deliveries and sends email that is due. First read `invoices.provider` and
`invoices.pending.count` in the summary: with the provider on and the count
above zero, the Run now also sends that group's due deliveries to Stripe when
it finishes. That is money and needs Ramidu’s go-ahead before it is pressed.
With the count at zero it sends nothing to Stripe.

**Needs Ramidu’s go-ahead.** Setting or changing `CRON_SECRET`, changing the
schedule, a redeploy. A Run now on a real group with Stripe connected and
`invoices.pending.count` above zero, as said under Safe: it sends that group's
due deliveries, a first try as much as a retry, so `invoices.retrying` being
off does not make it safe.

### `jobs.dead`

**Means.** A job on the job queue failed on every one of its tries (3 tries
for most jobs, waiting 5 and then 30 minutes between them; 1 try for `live`
and `train`), or was cut off on its last try, and no later run of the same
job for the same group has worked since. The work of that slot was not done.
Each owner of the group was told once in the bell ("A scheduled job stopped
after 3 tries"), once per job and day. A job that is one pass over every
group (`cleanup`, `train`) has no owner to tell and shows only here.

**Check.** `queue.deadJobs` lists the job names, how many rows of each are
dead and how long ago the oldest gave up. Why each try failed is in that
run's detail on System (the queue row itself stores only a fixed sentence).
`jobs.failed` will usually name the same job.

**Safe.** Nothing has to be done for the job to be tried again: its next
scheduled slot queues a new run, and the alert clears when that run, or any
later run of the job for the group, works. To do the work sooner, Run now the
same job once the cause is fixed; a Run now that works also clears the alert.
First read `invoices.provider` and `invoices.pending.count` in the summary:
with the provider on and the count above zero, the Run now also sends that
group's due deliveries to Stripe when it finishes. That is money and needs
Ramidu’s go-ahead before it is pressed. With the count at zero it sends
nothing to Stripe.

**Needs Ramidu’s go-ahead.** A dead `billing` job (it drafts invoices: money),
a dead `cleanup` or `train` (they cover every group and cannot be run from
System), any change to rows in the `job_queue` table, and anything that needs
a code change, a deploy or a key.

### `mail.skipped`

**Means.** No mail provider is set (`RESEND_API_KEY` and `MAIL_FROM`), so
email that was due has been kept as skipped instead of sent. The same notes
are still in each person's bell. A skipped email is never sent later, even
after a provider is set. Sign-in codes and reset links do not go through this
outbox and are not counted here. With a provider set this alert is off; the
count of older skipped rows stays in `mail.skipped` for the record.

**Check.** `mail.provider` and `mail.skipped` (count, oldest, newest). The
rows, with what each was, are in the outbox on System.

**Safe.** Nothing needs doing for the group to keep working: the bell carries
the same notes. A person with the right to send mail can write a new email
from the outbox once a provider is set.

**Needs Ramidu’s go-ahead.** Setting the mail keys (an environment variable),
and any re-sending of skipped rows, which has no button and would be a change
to production data.

### `mail.failed`

**Means.** The mail provider refused an email. It is marked failed and is not
tried again. The note it carried is still in the person's bell.

**Check.** `mail.failed` (count, oldest, newest). The provider's reason for
each row is in the outbox on System. Many at once usually means the sending
address or the key was refused; one usually means a bad address.

**Safe.** A person with the right to send mail can write the email again from
the outbox, to a corrected address if that was the cause. The failed row stays on
record and keeps this alert on: there is no way yet to mark it as dealt with.

**Needs Ramidu’s go-ahead.** Changing the mail keys or the sending domain,
and removing or re-queueing failed rows (production data).

### `invoices.stopped`

**Means.** A final invoice's delivery to Stripe stopped: it failed after its
last retry, or Stripe's answer said trying again could not help. The invoice
is still final here; finalizing never waits on Stripe. A note went to the bell
when it stopped. `invoices.partWay` counts deliveries where something already
exists at Stripe (kept in `delivery_progress`), and `invoices.unsure` those
where a call left and its answer was never saved.

**Check.** `invoices.stopped` (count, age of the oldest since it was
finalized), `invoices.provider`. The reason is on Billing, for the owner.

**Safe.** Read the reason on Billing and fix what it names (for example the
customer's details at Stripe). Nothing is sent by reading.

**Needs Ramidu’s go-ahead.** Pressing Retry on Billing (owner only). It sends
to Stripe, which is money. It is built to be safe to press: it resumes from
what `delivery_progress` says already exists, and when a delivery is unsure it
reads Stripe first and sends nothing until that read has answered. Any change
to the invoice row or at Stripe by hand also needs the go-ahead.

### `invoices.retrying`

**Means.** A final invoice's delivery to Stripe has failed at least once and
is waiting for its next try. Tries are spaced 1, 4, 12, 24 and 24 hours apart
and run after every job run for the group; after the last one the delivery
stops and `invoices.stopped` comes on instead. A note goes to the bell when a
delivery first fails.

**Check.** `invoices.retrying`, `invoices.pending` (count and oldest),
`invoices.unsure`, and that jobs are running (`jobs.overdue` empty), since a
retry only happens when a job runs.

**Safe.** Wait. It retries by itself. Read the reason on Billing.

**Needs Ramidu’s go-ahead.** Forcing a try now (Retry on Billing, or a Run now
on that group, which also runs due deliveries), and anything by hand at Stripe
or on the invoice row.

### `history.changed`

**Means.** A past row of the audit log, the decisions, the task history, a
locked result or the ledger no longer matches the seal taken the night after
it was written (`server/seal.ts`). The tables refuse edits, so this takes
someone working on the database directly, or a restore that lost rows.

**Check.** `guard.seal` gives how many seals were read and how many failed.
The last `seal` run on System lists their numbers; each seal's `from_at` and
`up_to` in `audit_seals` say which stretch of time it covers. Compare those
rows with the newest nightly copy from before, or with an export.

**Safe.** The next night's `seal` reads them again and changes nothing. Tell the
owner what is known.

**Needs Ramidu’s go-ahead.** Putting rows back, and any change to the database.
Never delete or rewrite a seal to clear this.

### `backup.off`

**Means.** One or more of the five backup settings is missing in Vercel, so no
copy exists outside Neon. Only Neon's own history window stands behind the data.

**Check.** The names: `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`,
`BACKUP_S3_KEY_ID`, `BACKUP_S3_SECRET`, `BACKUP_KEY` (32 characters or more).
`guard.backup.lastGoodAgeMs` is the age of the last copy that worked.

**Safe.** Nothing to press. A backup that is on and fails shows as `jobs.failed`.

**Needs Ramidu’s go-ahead.** Creating the bucket and adding the settings (an
account, and money past the free size). Steps are in "The nightly copy" below.

### `feeds.stale`

**Means.** At least one feed of one of the group's rooms is marked as needing
an update, by the same count every screen shows (`feedHealth` in
`lib/data/model.js`). Figures that read that feed are standing on old data.
This counts the feed states kept with the room. A Toast sync that has stopped
shows first as `jobs.failed` for `sync` and as "Toast sync stopped" in the
bell, and may not change this count.

**Check.** `feeds.rooms` gives each room's count of healthy, stale, partial
and off feeds. Sources, for that room, names the feed and what fixes it.

**Safe.** Bring the feed up to date the way Sources says: an upload, a
hand entry, re-reading a linked sheet (Run now `links`) or a Toast sync (Run
now `sync`). An entry can be undone from Add & Manage Data. Before either
Run now: first read `invoices.provider` and
`invoices.pending.count` in the summary: with the provider on and the count
above zero, the Run now also sends that group's due deliveries to Stripe when
it finishes. That is money and needs Ramidu’s go-ahead before it is pressed.
With the count at zero it sends nothing to Stripe.

**Needs Ramidu’s go-ahead.** Entering or changing a customer's data on their
behalf, connecting or disconnecting their Toast or 7shifts, and any change to
stored feed states in the database.

## The job queue

Since B9.2 the schedule does not run a job for every group in one loop.
`GET /api/cron/<job>` adds one row per group to the `job_queue` table (the
same job for the same group and hour is one row, so a slot delivered twice
runs once) and then works through what is due on the queue, oldest first, for
up to 180 seconds or 200 jobs. What is left waits for the next scheduled job
of any name, which drains it the same way. Run now makes its own row, runs it
in the request and answers with the result; it is never tried again.

- **Lease.** A worker takes a job with a 6-minute lease, longer than the 5
  minutes a job route may run. A run that crashed or was cut off is taken
  again after the lease; a worker that answers after its lease was taken over
  cannot write over the newer run.
- **Retries.** A failed run waits 5 and then 30 minutes and is tried again at
  the first drain after that; after 3 tries it is dead (see `jobs.dead`). On
  the current hosting plan a drain happens only when a scheduled job fires
  (the nightly slots), so a retry can wait until the next slot.
- **Backlog.** A row no worker has started stands for the next slot too, so a
  queue that is not draining does not grow by a row a night. `billing` is the
  exception: each month's row is kept and drafts the month it was queued in.
- **Order.** Training is taken only after every group's Mise run queued with
  it has ended.
- **Summary.** `queue` in the health summary: `queued`, `retrying`,
  `running`, `oldestQueuedAgeMs`, `dead`, `oldestDeadAgeMs`, `deadJobs`, and
  `open` (each job still on the queue by name: `running`, `retrying` or
  `waiting`, how many and since when). It is
  null, with `held.queue` saying why, on a database that has no `job_queue`
  table yet; there the routes run every job the old way.
- **Kept.** Rows that ended are deleted by `cleanup` after 30 days.

### Safe to run twice

A job can run twice: the scheduler can deliver a slot again in the next hour,
a lease can pass while a run is still going, and a failed run is tried again.
Each job, read from its code on 2026-12-05:

| Job | Safe to run twice | Why | Tries |
|---|---|---|---|
| `sync` | Yes | Each POS day is stored on (group, room, day) and replaced; the room's figures are rebuilt from the stored days; its notes are sent once. A second run pulls the next days of a backfill. Each run adds one line to the activity log | 3 |
| `links` | Yes | A tab that reads the same as the entry in use is left alone; a failure note is sent once per link and day | 3 |
| `agents` | Yes | A cycle refuses to start while one is running for the group (recorded as failed, tried again later); a cycle on unchanged data changes nothing | 3 |
| `detection` | Yes | Replaces the one snapshot per room | 3 |
| `proof` | Yes | A checkpoint is unique per test and day; a close is compare-and-set; each note is sent once per test | 3 |
| `reverify` | Yes | A reversal is compare-and-set; its note is sent once per test | 3 |
| `billing` | Yes | Rewrites the month's draft and never touches a final invoice; its note is sent once per month. Runs for the month it was queued in, whenever it runs | 3 |
| `cleanup` | Yes | Deletes by age; a second run finds nothing left | 3 |
| `live` | Yes | Replaces the one row per room and day. Kept at one try: a retry would be stale, and the next pull replaces it | 1 |
| `meeting` | Yes | Each reminder is sent once per action and stage, and once per room and day | 3 |
| `trends` | Yes | Replaces the snapshot; a signal's note is sent once | 3 |
| `week` | Yes | Sent once per room and week of data | 3 |
| `portfolio` | Yes | Each note is sent once per issue and once per week; replaces the snapshot | 3 |
| `mise` | Yes | Replaces what it keeps per room; a test's lesson is told once; the written read is cached by what it was written from. Covercast's self-check is kept in the same one row per room: the night ledger holds one entry per night (a second run replaces last night's), the fixed past nights are kept until too few are still scored, and its two notes are sent once (a changed restaurant once per room and change date, a corrected kind of night once per room, kind and month). Its 4:30 am run also keeps each room's forecast as issued (`forecast_issues`: one row per room, forecast day and issue day, so a second run writes nothing) and scores the days now in the data (a score is rewritten only when the day's data changed) | 3 |
| `sous` | Yes | A notice is sent once per finding and week of data; a brief is rewritten only when the data changed | 3 |
| `industry` | Yes | Merges the feed's points into what is kept and replaces it. No slot of its own: it runs inside Mise's scheduled run | 3 |
| `schedules` | Yes | A day's schedule is stored only when it differs from the latest kept | 3 |
| `recompute` | Yes | Reports only and never changes a booked result; a second run checks the days checked longest ago | 3 |
| `seal` | Yes | Takes a lock per group; a second run in the same hour finds nothing settled to seal, and reads the earlier seals again | 3 |
| `backup` | Yes | The day's copy replaces itself, and only parts that changed are sent | 3 |
| `train` | Not shown to be | A second pass the same night is a second training step on the same records, not a repeat of the first; on a real pool that step now also counts as one more quiet run of a new model beside the one in use. Kept at one try; it runs again the next night | 1 |

## Restoring from a backup

The rehearsal is scripted (see "Restore rehearsal" below) and needs a Neon
API key from Ramidu to run; until its evidence is committed it has not
happened (release record B9.5). Neon's own pages,
read 2026-12-08: [Instant restore](https://neon.com/docs/introduction/branch-restore),
[History window](https://neon.com/docs/postgres/backup-restore/history-window).

**What a restore is.** Neon restores a whole *branch* to a moment in its
history window: every table of every group on that branch, not one group or
one table. Before it does, Neon keeps the branch as it was under a new name
(`<branch>_old_<time>`), so a restore can itself be undone. Connections are
interrupted for a few seconds; the connection string does not change, so
`DATABASE_URL` in Vercel stays as it is.

**How far back.** Only as far as the project's history window: 6 hours on
Neon's Free plan (and at most 1 GB of history), a day by default on Launch and
Scale (up to 7 and 30 days). Past that there is nothing to restore from unless
a dump was taken. Read the window on the project's settings before promising
anyone a restore.

**Coversight keeps every group in one database.** So restoring production
rewinds every group, not only the one that lost something. For one group's
mistake, do not restore production. Instead:

1. In Neon, create a branch from production *at the moment before the
   mistake* (a branch from history; production is not touched).
2. From that branch, read the group's rows (every table that carries a group,
   listed in `lib/data/storage-policy.js` and `docs/STORAGE.md`, the same list
   the export in `server/team.ts` reads)
   and compare them with production.
3. Writing any row back into production is a change to the production
   database: it needs Ramidu's go-ahead, and is done by hand, table by table,
   children after parents.
4. Delete the branch when done; it holds customers' data.

A whole-production restore is only for damage across groups (a bad migration,
a bad job run everywhere). Then:

1. Stop new writes first: pause the Vercel crons and tell owners, because
   anything written between the restore point and now is lost from
   production (it stays readable on the `_old_` branch).
2. Note the time to restore to, from the security log, the job runs or the
   deploy history.
3. Restore in the Neon console (Backup & Restore, Restore from history) or
   `neon branches restore <branch> ^self@<timestamp>`.
4. If the restore point is before a migration, the code now running expects
   tables the database no longer has: redeploy the commit that matches, or
   run `pnpm db:migrate` again (Drizzle's journal skips the migrations the
   restored database already has).
5. Check `GET /api/health`, then the health summary on System for each group
   you can open, then resume the crons.

**Every step here needs Ramidu's go-ahead** (it changes the production
database). A Vercel Preview shares production's database, so a restore
"to test a preview" is a production restore.

## The nightly copy

`server/backup.ts` sends every real group, and the platform's accounts, to an
S3-compatible bucket outside Neon each night, locked with `BACKUP_KEY` before it
leaves. Only parts that changed are sent. It keeps 7 days, then Sundays, for 35
days; a deleted group is gone from the copies by then. On Sundays each newest
copy is put back into stand-in tables and checked row for row.

**Switching it on (Ramidu, once).** Make a private bucket at a company that is
not Neon (Cloudflare R2 has a free size), and an access key for that bucket
only. Make `BACKUP_KEY` with `openssl rand -base64 48`. Add the five settings to
Vercel, Production only. Keep `BACKUP_KEY` in a password manager too: without it
no copy can ever be opened, and Vercel will not show it again. Turn on the
bucket's object lock or versioning if it has one.

**Putting it back.** One command, on a computer with the five settings:

```
node scripts/backup/restore.mjs --list
DATABASE_URL=postgres://... node scripts/backup/restore.mjs --practice         # changes nothing
DATABASE_URL=postgres://... node scripts/backup/restore.mjs --all              # a new, empty database
DATABASE_URL=postgres://... node scripts/backup/restore.mjs --group <id> --replace   # one group, back to a day
```

`--all` needs a database that has been migrated (`pnpm db:migrate`) and holds no
people yet. Then point `DATABASE_URL` in Vercel at it and redeploy. Everyone
signs in again; passwords still work. `--replace` rewinds only the named group,
in one transaction that is undone if any table does not match the copy, and
leaves every other group alone. Both print what they did and how long it took.

**What can be lost.** At most what was written since the last copy (up to a day;
Neon's own history covers the last hours). **Needs Ramidu’s go-ahead** on the
production database, always.

## Uptime check

`.github/workflows/uptime.yml` runs every 5 minutes on GitHub (schedules
run from `main` only, and GitHub may start one a few minutes late). It reads
`GET /api/health` and the sign-in page through `scripts/release/uptime.mjs`.
Up means the health route answers 200 with `"database":"ok"` and
`"schema":"current"`, and `/login` answers 200. Each check gets three tries
20 seconds apart, so one slow cold start is not an alert.

- **Down:** an issue titled "Live site is down: ..." with the label `outage`
  is opened and assigned to the GitHub account in the repository variable
  `ALERT_GITHUB_USER` (the repository owner when unset). GitHub emails it and
  pushes it to the GitHub phone app. With the repository secret
  `ALERT_WEBHOOK_URL` set (a Slack or Discord incoming webhook, or an
  ntfy.sh topic), the same line goes there.
- **Still down:** one comment an hour on that issue, never a second issue.
- **Back up:** a comment with about how long it was down, and the issue is
  closed.

What the reason means: `database unreachable` (Neon is down, asleep past its
limit, or `DATABASE_URL` changed: check Neon's status page and the Vercel
env), `database not configured` (the deploy has no `DATABASE_URL`),
`schema behind` (the code was deployed but its migrations did not run: read
the deploy's build log for "applying migrations"; redeploying runs them
again), `sign-in page answered 5xx` or `could not connect` (Vercel: check the
deployment and Vercel's status page). Anything that changes production
(redeploy, roll back, touch the database) needs Ramidu's go-ahead.

The address checked is the repository variable `UPTIME_URL` (the Vercel
address when unset); set it when the app moves to its own domain.

## Rolling back

Vercel keeps every production deployment. Rolling back the *code* is instant
(Vercel > the project > Deployments > the last good one > Promote, or "Instant
Rollback") and leaves the database as it is. That is safe only when the code
being promoted still works on the current schema, which every pull request
checks: the `upgrade and rollback` check (`.github/workflows/release.yml`,
`scripts/release/upgrade-check.sh`) has the released code make a group with
saved rows, applies the new migrations on top, checks the new code reads that
group exactly like a fresh one and saves to it, then runs the released code
again on the new schema and has it read and save. A pull request whose
migration fails that last step must say how it rolls back before it merges.

Coversight's migrations are additive (new tables and nullable columns), so
there are no down migrations: rolling back means promoting the older code and
leaving the new tables in place. Run it locally with any empty scratch
database:

```
RELEASE_DB=postgres://user:pass@127.0.0.1:5432/scratch scripts/release/upgrade-check.sh origin/main
```

A rollback in production needs Ramidu's go-ahead. After one, check
`/api/health` (`schema` may read `current` for the newer code's count: the
older code ships fewer migrations, so it is never `behind`).

## Restore rehearsal

`scripts/release/restore-rehearsal.mjs` rehearses "Restoring from a backup"
without touching production: it makes a read-only Neon branch of production
as it was a while ago (`--ago 60` minutes by default, or `--at <time>`),
checks it is whole (the same migrations, every table, nothing newer than the
moment, rows present), times it, writes the evidence to
`docs/release/evidence/restore-rehearsal-*.json` and deletes the branch.

```
NEON_API_KEY=... NEON_PROJECT_ID=... node scripts/release/restore-rehearsal.mjs
```

The key is a Neon personal API key (Neon > Account settings > API keys); keep
it out of the repository and delete it when done if it is not needed again.
Production is only read (its connection is set read-only). The branch holds
customers' data while it exists, which is why the script deletes it; with
`--keep` it stays, and must be deleted by hand. Run it once a month, and after
any change to the Neon plan or project. Commit the evidence file: the
release gates read it.

## Load test

Two ways, judged by the same limits (`scripts/release/load-plan.mjs`: a
page's data under 2 seconds and a save under 1 second for 95 requests in 100,
Covercast under 2.5 seconds once worked out and 6 seconds the first time,
under 1% errors):

- **On one machine, real PostgreSQL** (`tests/release/load.test.ts`): makes
  groups of 10, 50 and 100 locations and has 50 people use each at once
  through the real route handlers. This is one server instance with no
  network.
  `LOAD_DB=postgres://user:pass@127.0.0.1:5432/scratch pnpm exec vitest run tests/release/load.test.ts`
- **Against staging over HTTP** (`scripts/release/load-test.mjs --url
  <staging> --cookies cookies.txt --seconds 3600` for the 60-minute hold,
  `14400` for the 4-hour soak). Staging only: it signs in and saves; it
  refuses the production address and preview links.

Both write their evidence to `docs/release/evidence/`.

## Release gates

`node scripts/release/gates.mjs --commit <sha> --url <staging>` runs the 11
gates in `docs/release/gates.json` for one commit on one environment: the
GitHub checks on that commit, the backlog items each gate waits on, live
probes (health and schema, every signed-in route refusing a request with no
session, security headers, the sign-in page), the evidence files above, every
page's acceptance score and the sign-offs a person records in `gates.json`
(`signoffs`: gate, what, by, date, commit). It writes
`docs/release/evidence/gates-<sha>.json`. A release is a commit on which all
11 pass.

## What this does not watch yet

- The site being down is pushed (see "Uptime check"); the alerts in this
  summary are still read, not pushed.
- No request, error-rate or latency numbers; no view across groups for the
  platform's own operator. The route answers only for the group in view.
- A dead event and a failed email cannot be marked as dealt with, so their
  alerts stay on until the row is changed in the database. (A dead job clears
  itself when a later run of that job works.)
- A job waiting on the queue has no alert of its own; a job that never
  started is reported by `jobs.overdue`.
- Sign-in mail (codes, reset links) is sent outside the outbox and has no
  count here.
