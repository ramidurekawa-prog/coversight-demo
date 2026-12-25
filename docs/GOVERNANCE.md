# Data governance

What Coversight holds for a restaurant, who may see it, where it can go, what
learns from it, and how anyone can check. `docs/STORAGE.md` says how data is
stored, `docs/PRIVACY.md` what is dropped or pooled. This page joins them and
keeps the score. An owner sees the same thing, for their own group and as last
measured, in Settings > Your data.

## The rules

1. **Every table has a class, a keeper and an end.** `lib/data/governance.js`
   gives each table a kind of data and who may see it;
   `lib/data/storage-policy.js` says how long it is kept and whether the export
   carries it. A new table without both fails the build.
2. **A group is walled off by the database, not only by the code.** Page reads
   and saves run inside `inGroup()` (`server/db/tenant.ts`): Postgres hides
   every other group's rows whatever the query says, and will not show a sealed
   key or an invite token at all. A new table with `org_id` needs the three
   lines from migration 0027 (row security, the policy, the grant).
3. **Nothing goes to an outside company that is not in the register.**
   `PROVIDERS` names each one, what it gets and what switches it on. A host the
   server names and the register does not fails the build.
4. **AI is the owner's choice.** `data.ai` off stops every AI call and every
   recording for the group at once. Each send is one line in `data_egress`: who,
   what for, how big, a fingerprint. Never the words.
5. **History is written once.** The audit log, decisions, task history, locked
   results, ledger, seals and the send log refuse edits. Each night's new rows
   are sealed with the night before (`server/seal.ts`).
6. **Every proven dollar can be followed back** to the days, the files and the
   upload or pull it came from (`server/trace.ts`, the packet page).
7. **There is a copy somewhere else, and it has been put back.**
   `server/backup*.{js,ts}`; every Sunday the newest copy is restored into
   stand-in tables and checked row for row.
8. **Names end.** After three years a stand-in takes every staff name on a
   stored day (`ageNames`), or sooner when someone asks (Your data).

## The score

Graded by us on the code, the same way before and after. A is "it does this, and
a test holds it to it". A+ also needs an owner or an outsider to be able to check
it, and nothing left that someone has to remember to do.

| Area | Before (Dec 21) | In this code | Live after merge | What moved it |
|---|---|---|---|---|
| Governance | B | A+ | A+ | Every table classed, every outside service registered, an owner's AI switch, names age out; all held by tests |
| Trust | A- | A | A | The database itself separates groups and hides keys on page reads and data saves, on top of the code's own filters |
| Auditability | B+ | A+ | A | History locked, sealed nightly, every AI and backup send logged. The seals leave the building in the backup, so live it waits for that |
| Traceability | B+ | A+ | A+ | Result to file in one tap, each file checked as it opens; uploads now record who and when |
| Manageability | B+ | A+ | A+ | One place shows what is held, where it goes, what learns and whether each guard is up |
| Resiliency | C | A+ | C | Nightly locked copy, weekly practice, one-command restore, tested end to end. Live it waits for its settings |

**What the last two need (Ramidu):** the backup bucket and its five settings, a
longer Neon history window (a paid plan), and one rehearsal on Neon itself.
**What Trust needs for A+:** someone outside Coversight trying to break in. We
cannot grade our own lock higher than A.

## The nightly copy

How to switch it on and how to put it back: `docs/release/RUNBOOK.md`, "The
nightly copy".

- **What:** every real group's rows in every table with `org_id`, plus accounts
  and how people sign in. Not sessions or codes, and not sample groups.
- **How it is locked:** AES-256-GCM with a key made from `BACKUP_KEY`, before it
  leaves. The storage company sees sizes and dates.
- **How much can be lost:** up to a day from the copy; hours from Neon's history.
- **How long back:** 35 days. Then a deleted group, or a removed name, is gone
  from the copies too.
- **Measured 2026-12-21** (local Postgres 16 and a local S3 server; not Neon,
  not a real bucket): two invented restaurants with a year of days each, 121,000
  rows, copied in 15 s including a practice restore, the next night in 3 s; both
  back in an empty database in 7 s, every row identical by fingerprint; one group
  rewound on its own in 4 s with the other untouched.

## What this does not cover

- **Someone with the database owner's password** can lift the locks. The seals
  then show it, but only against a copy of the chain they could not reach: an
  owner's export or the backup bucket.
- **Work that spans groups** runs outside the wall by design: sign-in, a
  person's list of groups, the network's pooled rows, the scheduled jobs, and
  saves of single decisions. Those still rest on their own filters and tests.
- **Free text** (notes, conversations, the decision log) keeps a name that was
  typed into it. Removing a person says so.
- **Outside reviews.** No SOC 2, penetration test or lawyer's review has been
  done. Nothing here says otherwise.

## Looking after it

| When | What | Who |
|---|---|---|
| Every night | Seal, copy, send log and name clean-up | The schedule |
| Every Sunday | All seals read, stored days rebuilt, newest copies practiced | The schedule |
| Every pull request | Classes, register, AI gate, wall, locks, restore, upgrade and rollback | GitHub checks |
| Every quarter | Read the register against the vendors' own terms; restore a real copy by hand | Ramidu, with Claude |
