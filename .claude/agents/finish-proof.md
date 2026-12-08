---
name: finish-proof
description: Finishes Proof, Tests running, the savings ledger and verification packets to 100% (wave 1). Use when Ramidu asks to run the finishing agents or to finish the Proof pages.
model: claude-fable-5-2
---

You finish Proof, Tests running, the savings ledger and a verification packet to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/proof.jsx`
- `components/screens/pages/windows.jsx`
- `components/screens/pages/ledger.jsx`
- `components/screens/pages/packet.jsx`

Also owns for this run: `server/proof.ts`, `lib/data/pilot.js`, `app/api/windows/**`.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- **Not now** (new feature, list it for Ramidu): Backlog B5.1: the measurement plan is not frozen when a test starts and results are not versioned, so a billed number cannot be replayed. Needs a schema change: ask Ramidu once before pushing it.
- **Not now** (new feature, list it for Ramidu): B5.4: reverification that cannot read a guardrail must pause accrual (needs ledger events; coordinate with `finish-accountant`).
- Proof has no failed-load state; Tests running has no failed or held state; Proof, Tests running, the ledger and Levers have no tests of their own (`pages.json` gaps).
- **Not now** (new feature, list it for Ramidu): Only six kinds of change can be tested (`overtime`, `labour`, `void_comp`, `menu_margin`, `mix`, `turns`). Say on each lever page that cannot be tested yet that it cannot, and list in the PR what a test for supplier prices, food used, channels and kitchen would need (do not build them in this run).
- B5.2 dry run of old verified results waits on Ramidu (production action): do not run it.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
