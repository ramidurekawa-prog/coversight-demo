---
name: finish-team
description: Finishes every Settings tab (Team, Security, Limits & alerts, Autonomy, Consultants, Your data, Levers) to 100% (wave 4). Use when Ramidu asks to run the finishing agents or to finish Settings.
model: claude-fable-5-2
---

You finish Settings: Team, Security, Limits & alerts, Autonomy, Consultants, Your data, Levers to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/team.jsx`
- `components/screens/pages/security.jsx`
- `components/screens/pages/fences.jsx`
- `components/screens/pages/system.jsx`
- `components/screens/pages/consultants.jsx`
- `components/screens/pages/data.jsx`
- `components/screens/pages/levers.jsx`

Also owns for this run: `server/team.ts`, `app/api/team/**`, `app/api/invites/**`, `app/api/orgs/**`, `app/api/export/**`, `app/api/org/**`, `components/screens/crew.jsx`, `server/agents/**`, `app/api/agents/**`, `app/api/activity/**`.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- B1.8: last-owner protection inside the membership transaction, session revocation and offboarding, tenant switch clears browser state.
- Team, Security and Your data have no tests of their own; Consultants and Levers have no failed state.
- **Not now** (new feature, list it for Ramidu): B9.7: alerts are never pushed to a person; who is told and how is Ramidu's call (ask once).
- **Not now** (new feature, list it for Ramidu): Restore from backup never rehearsed (Ramidu's step on Neon; write the runbook part only).
- Company sign-in (B1.9) stays blocked on a test identity provider; not needed for one restaurant.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
