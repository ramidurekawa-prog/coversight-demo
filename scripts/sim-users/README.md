# Simulated users

Hundreds of simulated restaurant people use Coversight in a real (headless)
browser, then a ranked findings report says what to fix: navigation,
understanding, layout, visuals, wording, accessibility, reliability.

```sh
pnpm build                                        # no DATABASE_URL: the browser-only demo
node scripts/sim-users/run.mjs --serve --quick    # ~60 sessions, about a minute
node scripts/sim-users/run.mjs --serve            # full: ~380 sessions (8 people x their tasks x 3 devices)
node scripts/sim-users/run.mjs --serve --judge    # + claude-opus-5-5 judges the screenshots (ANTHROPIC_API_KEY)
node scripts/sim-users/run.mjs --report-only      # rebuild the last report (e.g. after adding judgments.json)
```

Long runs: GitHub > Actions > **sim-users** > Run workflow. The report is in
the run summary and the `sim-users-report` artifact. The Claude Code agent
`.claude/agents/sim-user-tester.md` runs the whole thing and reports.

Output: `sim-results/<time>/` (not committed) with `report.html`,
`report.md`, `findings.json`, `sessions.jsonl` (every step of every person),
`pages.json` (page checks), `judge-pack.json`, `judgments.json`, `screens/`.

## How a simulated person works

| File | What it holds |
|---|---|
| `personas.mjs` | 8 people (owner busy / tired on phone / older on zoomed laptop / on iPad, GM before open / new GM, floor manager mid-shift, accountant at month end) and 6 devices |
| `tasks.mjs` | 19 things they come to do, in their own words, with the pages that answer them |
| `decide.mjs` | how they pick what to press (pure, unit tested) |
| `probe.mjs` | what they can see and press; the page checks |
| `session.mjs` | one person, one task, one browser |
| `judge.mjs` | the screenshot judge (claude-opus-5-5) and the optional model-driven navigator |
| `report.mjs` | findings, ranking, report files |

Each person takes in a few words per screen (reading budget), menus at twice
that, in the order the eye goes, and presses what best matches their own
words for the goal. Nothing matched: close a panel in the way, open the phone
menu, scroll, scroll a menu taller than the screen, open closed menu groups,
search (only people who use search), go back, give up. Patience is a number of
moves. Tired and older people on touch screens sometimes miss targets under
32 px.

**Measured:** done or not, presses, scrolls, presses that changed nothing,
dead ends (a page their role can't open, a crash, going back), thumb misses,
unfamiliar words pressed, whether the answer was on the first screen when they
arrived, browser errors and failed requests, and per page: words and numbers
on the first screen, filled main buttons, targets under 44 px on touch, text
contrast under WCAG AA, unnamed controls, unlabeled fields and charts,
sideways scrolling, text under 12 px, time to ready.

**Modelled time** = reading at the person's speed + 1.5 s per press (2 s on
touch) + 1 s per scroll + the real page load. It compares tasks; it is not a
stopwatch on a person.

**Judged:** with `--judge`, each page (phone and desktop) and the places people
got stuck most are shown to claude-opus-5-5 in character, against Ramidu's
rules (8-year-old test, visuals over text, one main button, fix in place,
claim labels on every dollar). With no key the run writes `judge-pack.json`
and a Claude Code session can judge the same pictures in the same format.
`--llm-nav` lets the model choose every press as the persona (slower, costs
more, more human).

## Limits

- GM, floor manager and accountant use the demo's view-as switch (its chrome
  is hidden). The demo has no floor role, so the floor manager sees the GM view.
- Sample data only; real-restaurant states (empty, delayed feeds, errors) show
  only where the sample has them.
- With no database every `/api/` call answers 503 by design; those are not
  counted as errors.
- The page checks are quick, dependency-free checks, not a full WCAG audit.
