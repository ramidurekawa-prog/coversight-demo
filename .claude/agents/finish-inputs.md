---
name: finish-inputs
description: Finishes the Data page (Add today, Connections, Connect your POS) to 100%, backend first (wave 2). Use when Ramidu asks to run the finishing agents or to finish the Data page.
model: claude-fable-5-2
---

You finish Data: Add today, Connections and Connect your POS to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/inputs.jsx`
- `components/screens/pages/sources.jsx`
- `components/screens/pages/connect.jsx`

Also owns for this run: `components/screens/bring-in.jsx`, `components/screens/toast-import.jsx`, `server/links.ts`, `server/extract.ts`, `app/api/inputs/**`, `server/toast-conn.ts`, `server/pos-sync.ts`, `app/api/toast/**`.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- **Not now** (new feature, list it for Ramidu): B3.4: each day's close (net sales, guests, hours, labor cost, optional food cost) carries its source and status per field, the location's time zone and business day, and zero vs missing.
- B3.6: one set of checks and bounds for paste, CSV, Excel and photo rows; exports safe from formula injection.
- **Not now** (new feature, list it for Ramidu): B3.3b: on a 409 show the colleague's change beside yours.
- **Not now** (new feature, list it for Ramidu): Uploads should land in the standard layer on the server (`server/storage.ts`, `lib/data/standard.js`).
- Sources has no failed-load state of its own; Connect your POS has no tests of its own.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
