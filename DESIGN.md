---
version: 1
name: Coversight
description: A restaurant operations decision system for owners and GMs. Warm cream canvas, ink-navy structure and data, one persimmon action per page, green for anything good. Calm, legible, money-first, and honest about how sure every dollar is.

colors:
  canvas: "#F8F6F0"
  surface: "#FFFFFF"
  surface-sunken: "#F2EEE6"
  ink: "#172536"            # text, structure, data
  ink-secondary: "#536477"
  ink-faint: "#5F6A75"
  border: "#E4E3DF"
  border-strong: "#D3D0C8"
  primary: "#FF8050"        # persimmon: the one action and the selected thing (fills, icons)
  primary-active: "#F25E28" # persimmon for large type (24px+), 3.3:1
  primary-text: "#B34318"   # persimmon words and links, 4.9:1 or better on every light surface
  on-primary: "#172536"
  selected-bg: "#FFEEE6"
  good: "#1E7A61"           # success-600/700: 4.8:1 or better on cream and its own chip
  problem: "#B54046"        # error-600: 5.1:1 on cream
  caution: "#B97923"        # warning-500: fills only
  caution-text: "#94600F"   # warning-600: amber words, 4.8:1
  sidebar: "#142131"
  chart-1: "#172536"
  chart-2: "#5F7189"
  chart-3: "#A7B2C0"
  dark-canvas: "#0B0C10"
  dark-surface: "#14161D"
  dark-ink: "#EAEAF0"

typography:
  family: Manrope
  hero-number:   { fontSize: 44px, fontWeight: 700, lineHeight: 1.05, letterSpacing: -0.02em }
  page-headline: { fontSize: 36px, fontWeight: 600, lineHeight: 1.12, letterSpacing: -0.03em }
  key-number:    { fontSize: 28px, fontWeight: 600, lineHeight: 1.1 }
  section:       { fontSize: 25px, fontWeight: 600, lineHeight: 1.2 }
  card-title:    { fontSize: 20px, fontWeight: 600, lineHeight: 1.3 }
  body:          { fontSize: 17px, fontWeight: 400, lineHeight: 1.5 }
  control:       { fontSize: 16px, fontWeight: 500, lineHeight: 1 }
  small:         { fontSize: 15px, fontWeight: 400, lineHeight: 1.5 }
  label:         { fontSize: 13px, fontWeight: 500, lineHeight: 1.3 }
  chart:         { fontSize: 12px, fontWeight: 500, note: "inside charts only" }
  numerals: tabular-nums lining-nums (set on body)

rounded:
  ctl: 8px     # buttons, inputs, chips, tiles inside a card
  box: 12px    # cards, panels, dialogs
  pill: 999px  # dots and avatars only

spacing: [4, 8, 12, 16, 24, 32, 48]
layout:
  page-column: 1200px
  gutter: { desktop: 32px, phone: 16px }

elevation:
  box: "0 1px 2px rgba(23,37,54,.05) + 1px border"   # resting surfaces
  pop: "0 12px 32px -8px rgba(23,37,54,.18), 0 2px 6px rgba(23,37,54,.06)"  # menus, dialogs, drawers

motion:
  duration: 150ms
  easing: ease-out
  properties: [color, background-color, border-color, box-shadow, opacity]
  reduced-motion: none
  moments: "the nine in docs/DESIGN_SYSTEM.md (Motion), all in components/motion.jsx and app/motion.css; nothing else moves"

components:
  button-primary:   { bg: "{colors.primary}", text: "{colors.on-primary}", radius: "{rounded.ctl}", rule: "one per page" }
  button-secondary: { bg: "{colors.surface}", border: "{colors.border-strong}", radius: "{rounded.ctl}" }
  card:             { bg: "{colors.surface}", radius: "{rounded.box}", shadow: "{elevation.box}" }
  claim-chip:       { fontSize: 13px, radius: "{rounded.ctl}", kinds: [Estimated, Modeled, Causal, Bookable, Observed], rule: "icon + word, never colour alone" }
  page-tabs:        { style: underline, selected: "{colors.primary}" }
  skeleton:         { class: .cv-skel, rule: "never a blank page or the word Loading" }
---

# Coversight design system

This file is the single description of how Coversight looks. The values live
in code: colours in `app/theme.css` (Persimmon & Ink), the scale in
`app/system.css`, the kit classes in `app/globals.css`. If the code and this
file disagree, the code is right and this file gets fixed.

References used, in "inspired by" mode only (their discipline, never their
look): Mercury for calm money trust, Stripe for tabular money type, Linear for
density and precision.

## Overview

Coversight is used by restaurant owners and GMs between services, often on a
phone, with little time and no wish to read. Every screen answers four things
in this order: what is happening, what it is worth, what to do, and how we will
know it worked. The look is quiet so the money and the one action stand out.

Mode: **Operate**. The app reads first as a working operations tool: standard
tabs, tables, selects and nav. Colour does real jobs. The signature move is the
**claim strength on every dollar**: each figure carries how sure we are
(Estimated, Modeled, Causal, Bookable, Observed) as an icon and a word.

## Colors

| Role | Token | Rule |
|---|---|---|
| Action, selected | `--primary` #FF8050 | The one filled button per page, the selected tab, the active nav mark. Fills and icons only. |
| Persimmon words | `--primary-text` #B34318 | Text links and small persimmon labels. #FF8050 is 2.5:1 on white and fails as text. |
| Persimmon large type | `--primary-active` #F25E28 | Only at 24px and up (3.3:1). |
| Structure and data | `--fg-1` / `--accent` #172536 | Text, chart marks, key figures. |
| Good | `--success-600` #1E7A61 | Anything positive or potentially positive. Potential keeps its claim chip. Text-safe on every light surface. |
| Problem | `--error-600` #B54046 | A real problem only, never decoration. Text-safe on every light surface. |
| Caution | `--warning-500` fill, `--warning-600` words | Delayed data, estimates, things to check. |

Status colours always come with an icon and a word. Never use persimmon for
data, and never use a status hue as a chart series.

## Typography

Manrope everywhere, figures included, with tabular numerals set on `body`.
The scale is 13 / 15 / 17 / 20 / 25 / 28 / 36 / 44 px, plus 16 for controls
and 12 inside charts. Weights: 400 body, 500 labels, 600 titles and figures,
700 hero numbers only. Sentence case everywhere; no letter-spaced or uppercase
labels.

## Layout

One 1200 px column with 32 px gutters (16 on a phone), shared by the page
body, its tabs and its agent strip. Spacing on a 4 px grid: tight inside a
group, generous between groups, more space above a heading than below it. The
navy sidebar and the top bar sit flush to the window edge.

**Headline first.** A page opens with its answer as the headline. Context
(which page, which room, which period) sits on a quiet line under the headline
and its subtitle, never as an eyebrow above it (`PageHead` in
`components/screens/core.jsx` does this for every page that uses it).

## Elevation and shape

Two radii (`--r-ctl` 8, `--r-box` 12) and two shadows (`--shadow-box` resting,
always with a 1 px border; `--shadow-pop` for things that float). No glow under
buttons, no lift on hover, no gradients on surfaces. A gradient is allowed only
as a data encoding (a range bar, a texture for "partial" or "extra").

## Components

- **Buttons:** one filled persimmon button per page. Everything else is
  secondary (white with a hairline) or a text link in `--primary-text`.
- **Cards:** white, 12 px, 1 px border plus `--shadow-box`. Never nest cards.
- **Claim chips:** 13 px, icon plus word. The icon shape differs per kind
  (dashed ring, sigma, split, seal), so the chip never relies on colour.
- **Tabs:** underline tabs only (`.cv-pagetabs`). Segmented controls show the
  chosen option as a white tile with a hairline.
- **Loading, empty, error:** `.cv-skel` shapes where content will be,
  `.cv-empty` for nothing-here-yet, `app/error.tsx` with Try again first.
- **Touch:** nothing pressable is smaller than 24 px; checkboxes and radios
  are 18 px with room around them.
- **Browser surfaces:** text selection, caret, checkbox and range accents are
  themed persimmon; link underlines sit 3 px below the text.

## Charts

Charts follow the dataviz method: pick the form first, colour last.

- **Graph rule:** every time chart shows *Now* (actual, solid ink), *Coversight's
  call* (forecast, dashed, with its 80% range shaded) and *Target* (the
  optimized outcome, green, labelled potential until proven). Each line is
  labelled directly, so identity never rests on colour.
- **The ink ramp is sequential, not categorical.** `--cat-1..3` are one hue,
  dark to light. Use them for ordered things (this week, last week, the usual),
  never for unrelated series. The validator reads them as grey because they
  are; that is intended. `--cat-3` is 2.2:1 on white, so it only ever marks a
  reference or background shape, with a visible label.
- **One axis.** Never two y-scales on one chart.
- Thin marks: 2 px lines, 4 px rounded bar ends, 2 px gaps between bars,
  recessive grid, labels in text colours (never the series colour).
- Hover gives a tooltip on every interactive chart, and the same numbers are
  reachable without hover (a table, a tap, or the labelled figure).
- Phone: chart labels stay at 12 px; show every other label rather than shrink.

## Voice

Plain owner language, US spelling, short sentences, one number per item. Name
the action on the button ("Approve package", not "Submit"). Say "potential"
until a test proves a saving. No exclamation points, no "unlock", "seamless"
or "powerful", and no "it's not X, it's Y". The full voice and positioning
notes live in `.agents/product-marketing.md`.

## UX laws

Every page is checked against these nine. They decide close calls; the
rules above say how.

| Law | What it means here | How we meet it |
|---|---|---|
| Jakob's law | People expect Coversight to work like the apps they already use. | Left sidebar, top bar with search, bell and gear, underline tabs, tables and side panels, the way Linear, Stripe, Toast and 7shifts do them. No new patterns for old jobs. |
| Hick's law | More choices, slower decisions. | One recommended action per item, preselected. Secondary choices go behind "More" or a tap. A list that is mostly fine puts what needs you first and groups the rest under one header line (the Data page's "9 of 12 up to date"). Group, don't hide: no click-to-find folds just to shorten a page (long pages get the "On this page" bar instead). |
| Miller's law | People hold about 5 to 7 things at once. | Groups of 7 or fewer: at most five asks on Today, menu sections of four pages or fewer with one open at a time, seven ways to add data. Longer lists are split into labelled groups, never hidden. |
| Fitts's law | Big, close targets are faster to hit. | The one primary button is at least 44 px tall on every screen (`app/system.css`) and sits next to the decision it acts on. Anything pressable is at least 24 px, 44 px on touch; a bare checkbox gets a 44 px hit area. |
| Von Restorff effect | The one thing that looks different gets noticed. | Persimmon is only the one primary button and the selected tab or nav item. Counts, numbers, kickers and accents are ink; a proposed fix is green. Never two persimmon targets on one screen. |
| Doherty threshold | Under 400 ms, people stay in flow. | Something real paints at once: skeletons where content will be, never a blank page. Heavy reads (Covercast, Sous) run after the first paint and are cached; costly reads are worked out once per room load, never once per card. Every tap answers within 400 ms with a change, a toast or a pending state. |
| Goal gradient effect | People speed up as they near the end. | Show how far along a job is: Today's Suggested, Approved, Done, Proven bar, test windows by day, the 12-week green streak, and "9 of 12 up to date" bars on setup and data. Bars that fill toward done fill green. |
| Aesthetic-usability effect | Polished screens are trusted and forgiven more. | This file: one type scale, two radii, two shadows, tabular figures, no gradients or decoration. Polish never hides a decision or a safety note. |
| Peak-end rule | People remember the best moment and the last one. | End jobs on a clear, honest win: "You're caught up" with what is already proven, a committed plan confirmed in words, a closed test shown as Proven in green. Never end on an empty box or a dead end. |

## Do's and don'ts

Do:
- Lead with the money headline and one clear action.
- Put detail behind a tap, in place on the same page.
- Show the same number for the same thing on every page.
- Label demo, manual, forecast and verified values.

Don't:
- Add a font size, radius, shadow or colour outside this file.
- Use persimmon #FF8050 for words, or amber #B97923 for words.
- Put an eyebrow label above a headline.
- Use emoji, sparkle icons for AI, coloured card stripes, or a second filled button.
- Show a saving as "saved" before it is verified.
- Put persimmon on a count, number or label (it competes with the one button).

## Responsive behavior

Test at 1440, 1024, 768 and 390 px. No horizontal page scroll. Card grids
collapse to one column under 720 px. Page headlines step from 36 to 28 px on a
phone; hero numbers from 44 to 36.

## Iteration guide

1. Read this file, then `docs/COVERSIGHT_DESIGN_SYSTEM.md` (product intent).
2. Use a kit class before adding one; use a token before adding a value.
3. Check contrast on the rendered page, not the token sheet: 4.5:1 for words,
   3:1 for 24 px+ and for icons.
4. Screenshot desktop and phone with Playwright before calling it done.
