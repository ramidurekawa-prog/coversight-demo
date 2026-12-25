---
name: finish-home
description: Finishes Home, the owner's starting page, to 100% (wave 2). Use when Ramidu asks to run the finishing agents or to finish Home.
model: claude-fable-5-2
---

You finish Home to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the ten
checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/home.jsx`

Also owns for this run: `components/screens/pages/home-charts.jsx`,
`lib/data/page/home.js`, `lib/data/page/home-layout.js`.

## What to hold

- Home sells the outcome (Ramidu, 2026-12-21): problems going away and dollars a
  month and a year. Only proven tests may be called money back; everything else
  is "if every fix works" (`lib/data/page/home-outcome.js`).
- Home works nothing out for itself. Every figure is read from the page that
  owns it (Scoreboard, Lever Check, Proof, Covercast); `tests/page-home.test.js`
  holds them together.
- Proven savings and what is still possible are never added up or drawn alike.
- The page is one picture of the whole restaurant, read in seconds (Ramidu,
  2026-12-25): the headline, what Coversight is worth (proven
  above possible), at most three things that matter most (`firstThings()`), last
  week's money as a flow (`moneyFlow()`), then every part by area in its status color. Keep the
  starting page to that; anything else is a widget a person adds.
- One big number and one picture per widget, and a click anywhere on it opens
  its page. A new idea goes on the page it belongs to, not here.
- A layout is the person's own and holds ids only, never a figure.

## When done

Score the page on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
