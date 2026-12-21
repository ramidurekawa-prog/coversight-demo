# Privacy: what is kept, what is pooled, and why it holds up

How Coversight keeps a restaurant's data private while still learning across
restaurants. `docs/STORAGE.md` says how data is stored and kept;
`docs/NETWORK.md` and `docs/NETWORK_LAYER.md` say what the network computes.
This page is the one place for the privacy rules that cut across them, and the
checklist a lawyer reads before the first restaurant signs. It is not legal
advice.

## Where the data lives

One Postgres database on Neon, connected through Vercel (Storage). Every
account's data is in it. Once the nightly copy is switched on, a locked copy of
every real group is also kept for 35 days in storage outside Neon, which cannot
read it (`docs/GOVERNANCE.md`).

Why not Supabase: Supabase is also hosted Postgres. Coversight already does
what Supabase would add (sign-in is Better Auth, files are not stored, every
table and migration is Drizzle), so moving would mean copying every table and
every account for no new safety. The privacy rules below live in the app's
code and tests, so they hold on any Postgres. Stay on Neon unless a real need
appears (for example a customer who requires a specific host).

## Three walls

1. **Between groups.** Every row a group owns carries `org_id`, and every read
   filters on it (`tests/storage.test.ts`, `tests/own-org.test.ts`,
   `tests/tenant-storage.test.js` for the browser). Page reads and saves also
   run behind the database's own row security (`tests/tenant-wall.test.ts`). Deleting a group removes
   every row in one statement.
2. **Between roles.** `lib/auth/roles.js` `can()` decides what each role sees;
   floor managers and accountants never see a person's performance figures.
3. **Between a group and the network.** Only de-identified records, patterns
   and models leave a group, only with the owner's yes, and only through the
   validators below.

## What is never kept

`lib/data/privacy.js` `withoutContacts()` drops guest and staff contact
details before anything is stored, the original payload included: a guest's
name, email, phone, address, loyalty number, tab name and card digits; a
staff member's email, phone, outside id and passcode; and free text a guest or
server typed (special requests, delivery notes, comments). No figure reads any of
them (`tests/privacy.test.ts` checks a Toast sync with and without them gives
the same figures and replays the same). A staff member's name is kept: the
labor and schedule pages show it to the roles allowed to see it.

This makes the draft privacy policy's line "Coversight does not collect guest
contact details" true of the stored data, not only of the screens.

## The network (restaurants like yours)

### Consent

- Off until the group's owner says yes on How We Work (`network.share`; only
  `group.own` may write it).
- A yes is saved with the wording the owner saw (`SHARE_TERMS` in
  `lib/ai/record.js`). The server refuses a yes without the current wording,
  and when the wording changes materially (bump `SHARE_TERMS`), every older yes
  stops counting until the owner says yes again.
- A no takes the group out at once: its records and patterns, and every model
  copy in every group (a model may have learned from it); the next training
  pass starts from the groups that still share. Deleting the group does the
  same.
- Sample groups and rooms still holding the template's figures never join.

### What can leave a group

Each pooled kind passes an allow-list that rejects, never trims:

| Kind | What it holds | Validator |
|---|---|---|
| Decision records | lever, move kind, kind of place, size band, state, month, ending, result as a share of weekly sales | `shareable()` in `lib/ai/record.js` |
| Patterns | busy days and hours, seasons, lunch and dinner, mix, as shares or indexes of the room's own average; kind of place, US region, size band | `shareablePattern()` in `lib/ai/patterns.js` |
| Models | trained parameters only | each trainer's `shareable()` |

Never: a name, room, person, dish, dollar figure, price, date finer than a
month, or a record from a price-setting lever (Menu, Channels).

### Smallest groups

Nothing is built or shown from a handful of restaurants:

| Floor | Value | Meaning |
|---|---|---|
| `NETWORK` | 20 restaurants, 5 groups | nothing shows until the whole pool holds this |
| `K_ANON` | 5 restaurants, 3 groups | smallest cell any aggregate is built from |
| `BENCH_MIN` | 10 restaurants, 3 groups | smallest cell a benchmark is shown from |
| `MIN_LOCATIONS` | 3 | per playbook lever |

The viewer's own group never counts toward what it is shown, and one owner
with many groups counts once.

## Legal map (for the lawyer)

**California (CCPA as amended by CPRA).** Restaurant operating figures are
business data; the personal information in scope is staff (names, shifts,
pay) and, until now, guest contact details in POS payloads. Coversight acts as
the restaurant's service provider: it uses the data only to run the service for
that restaurant. The network pools only data that is de-identified by design
(no person field at all, aggregate floors above). For data to count as
de-identified under Cal. Civ. Code 1798.140(m) a business must:

1. take reasonable measures so it cannot be linked to a person or household
   (the allow-lists and floors above);
2. publicly commit to keep it de-identified and not try to re-identify it
   (How We Work now says so; the privacy policy should say it too);
3. contractually bind anyone it shares the data with to the same (nobody
   outside Coversight receives pooled data today; the pilot agreement should
   say so).

Data minimization: CPRA requires keeping personal information only as long as
reasonably necessary. Original data is kept 7 years so a billed result can be
rebuilt for an audit (decided 2026-12-04); with contact details dropped, what
remains is staff names and shifts tied to labor figures. The lawyer should
confirm 7 years is justified for those, or whether staff names should be
replaced by references after a shorter time.

**Competitors sharing data (antitrust).** Price-setting levers never pool, and
benchmarks are historical (by month) and built from many restaurants in
several groups. The US agencies withdrew their old "safety zone" for
information exchanges in 2023, so this is judged case by case: the lawyer
should review the floors before the network is turned on for real.

**Wording to add to the drafts** (Coversight pilot: draft terms, privacy policy
and pilot agreement):

- Privacy policy, Pooling: "Pooled data is de-identified. We keep it that way,
  never try to work out which restaurant or person it came from, and never sell
  it or share it outside Coversight."
- Pilot agreement, Data: "If the owner turns on sharing, Coversight may use the
  Restaurant's de-identified records and patterns, combined with other
  restaurants', to improve suggestions for all participating restaurants. The
  owner can turn it off at any time, and Coversight then removes them."
- Privacy policy, Guests: keep "Coversight does not collect guest contact
  details", now true of stored data.

## Backups and restore

Neon keeps a point-in-time history. The nightly copy (`docs/GOVERNANCE.md`) is the second backup, once it is switched on. Its length
depends on the Neon plan (the Free plan's window is short, a matter of hours;
paid plans keep days). Before a paying restaurant's data is in it:

1. Move the Neon project to a paid plan and set the history window to at
   least 7 days (Neon console, project Settings).
2. Rehearse a restore once on a branch (runbook in `docs/STORAGE.md`).
3. Switch on the nightly copy outside Neon (`docs/release/RUNBOOK.md`, "The nightly
   copy"), so a lost Neon account is not a lost company.

## Still open

- Database-level group isolation (Postgres row security on the storage
  tables): a migration, so it waits for Ramidu's go-ahead and a dry run.
- Toast export files and other POS files uploaded in the browser are not yet
  kept on the server; when they are, they go through `keepRaw()` and so through
  `withoutContacts()`.
- A person asking for their own data to be deleted (a staff member under CCPA)
  is handled by the restaurant today; a per-person delete tool is not built.
