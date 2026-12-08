---
name: finish-accountant
description: Finishes the Accountant and Billing pages to 100%, backend first (wave 4). Use when Ramidu asks to run the finishing agents or to finish Accountant or Billing.
model: claude-fable-5-2
---

You finish Accountant and Billing to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/accountant.jsx`
- `components/screens/pages/billing.jsx`

Also owns for this run: `server/billing.ts`, `lib/data/billing.js`, `app/api/billing/**`.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- **Not now** (new feature, list it for Ramidu): Blocks a paid pilot today. B6.1: versioned ledger events, a credit application table with a unique constraint, balances from one function (schema change: ask Ramidu once).
- **Not now** (new feature, list it for Ramidu): B6.2: monthly reconciliation with entered P&L totals, frozen package versions, named accountant approval.
- **Not now** (new feature, list it for Ramidu): B6.4: an explicit "uncertain" delivery state and reconcile before retry. Stripe stays off: never send, never set a key.
- Founder question: the billing job drafts a subscription for a month before the group had data. Ask Ramidu with a recommendation.
- **Not now** (new feature, list it for Ramidu): Until Stripe is on, the page should let the owner print or download an invoice to send by hand.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
