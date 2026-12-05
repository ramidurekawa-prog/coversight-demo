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

It is **not shown on any screen yet**. Showing it on System is owed (release
record, B9.7); until then it is read by calling the route while signed in.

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

## What this does not watch yet

- No one is paged: the summary is read, not pushed. Sending these alerts to a
  person (and to whom) is not built.
- No request, error-rate or latency numbers; no view across groups for the
  platform's own operator. The route answers only for the group in view.
- A dead event and a failed email cannot be marked as dealt with, so their
  alerts stay on until the row is changed in the database.
- Sign-in mail (codes, reset links) is sent outside the outbox and has no
  count here.
