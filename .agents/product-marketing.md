# Product Marketing Context
**Document version:** v1
**Last updated:** 2026-12-01

Auto-drafted from the repo (README, CLAUDE.md, docs/, lib/data/billing.js) and
Ramidu's standing product direction. Items marked `[NEED: ...]` are gaps to fill
with real evidence; never fill them with invented numbers. The marketing
skills (copywriting, brand review, CRO, sales enablement) read this file.

## Product Overview
**One-liner:** Coversight finds where a restaurant is losing money, tells the team the one fix to make today, and proves whether it worked.
**What it does:** Reads the restaurant's own POS, schedule, invoices and counts; spots money leaks across sales, labor, menu prices, supplier prices, food used, giveaways, kitchen speed, tables and delivery; drafts the fix for a person to approve; then measures the result in a test window and only counts a saving once it is proven.
**Category:** Restaurant operations and profit system that sits above the POS (customers shop it next to restaurant BI, labor forecasting and back-office tools).
**Type:** B2B SaaS, web app for desktop and phone.
**Business model:** A monthly subscription per location plus a performance fee on verified savings only (defaults in code: $349 per location a month, 15% of the proven lower bound; reversed results are credited back). [NEED: confirm public pricing before it appears in marketing.]

## Target Audience
**Target companies:** Independent restaurants and small groups (1 to about 10 locations) on Toast, full service and fast casual. Coversight is single-site first for now.
**Decision-makers:** Owner (buys), GM (uses daily), group controller or outside accountant (signs off the proven savings).
**Primary use case:** The morning check: what happened last night, what is planned today, what to fix before doors open.
**Jobs to be done:**
- Keep prime cost (food plus labor) in line every week without living in spreadsheets.
- Staff each shift to the guests who actually come, with a safe floor.
- Know which changes really made money, in numbers an accountant accepts.

## Personas
| Persona | Cares about | Challenge | Value we promise |
|---|---|---|---|
| Owner | Profit, cash, not being surprised | Sees the P&L weeks late; POS reports show what happened, not what to do | One page that says what to fix and what it is worth |
| GM | A smooth shift, a fair schedule, fewer fires | No time to read reports between services | One decision at a time, ready to approve |
| Controller / accountant | Numbers that hold up | Vendor "savings" claims that never reconcile | A period package with every saving traced to its test |

## Problems & Pain Points
**Core problem:** Margins in restaurants are thin and leak in many small places (an extra server on a slow night, a supplier price creep, a dish priced under its cost, comps at the register).
**Why alternatives fall short:** POS reports and native POS AI describe the past; spreadsheets depend on one person; consultants are expensive and leave; most tools claim savings they never prove.
**What it costs them:** [NEED: real figures from pilot restaurants.]
**Emotional tension:** Owners feel they are working hard and still guessing.

## Competitive Landscape
**Direct:** Marble (forecast-driven staffing, prep and ordering with drafted actions) and Tenzo (forecasting and cross-site reporting). Both stop short of proving the result of each change.
**Secondary:** The POS's own reporting and AI (Toast), labor tools such as 7shifts.
**Indirect:** Spreadsheets, a bookkeeper's monthly P&L, a restaurant consultant.
Do not build camera, voice or photo capture like Marble; Coversight uses data the restaurant already has.

## Differentiation
**Key differentiators:** Proof of results (a test window and an honest claim strength on every dollar); one recommended fix at a time with the money attached; consultant agents that learn from every result in that room; works with manual entry when an integration is missing.
**How we do it differently:** Every figure is computed from one model and labelled Estimated, Modeled, Causal, Bookable or Observed. Nothing is called "saved" until a test proves it.
**Why that's better:** The owner can trust the number, and the accountant can book it.
**Why customers choose us:** [NEED: reasons from real customers.]

## Objections
| Objection | Response |
|---|---|
| "My POS already has reports and AI." | It shows what happened. Coversight says what to change today and then proves whether it worked. |
| "I don't have time for another app." | The morning check is one page and one decision, built to take a couple of minutes. |
| "Savings claims are always inflated." | We only count the lower bound of a verified test, and credit back anything that reverses. |
**Anti-persona:** Large chains with an in-house analytics team and data warehouse; restaurants not willing to share POS data.

## Switching Dynamics
**Push:** Rising labor and food costs; late, unclear P&Ls. **Pull:** One clear fix a day, paid partly on proven results. **Habit:** Running the restaurant from the POS and gut feel. **Anxiety:** Data access, staff pushback on scheduling changes, being sold savings that are not real.

## Customer Language
**How they describe the problem:** [NEED: verbatim phrases from owner interviews.]
**Words to use:** money, guests, covers, staff, schedule, food cost, labor, prime cost, giveaways, the fix, proven, potential.
**Words to avoid:** leverage, optimize, unlock, seamless, AI-powered magic; jargon such as "usage variance" (say "food used but not sold") or "comps" alone (say "giveaways").
| Term | Meaning |
|---|---|
| Covercast | Coversight's forecast of guests and sales |
| Sous | The AI teammate on every page |
| Mise | The always-on brain behind the agents (explained only on How We Work) |
| Lever | One money area (labor, menu prices, supplier prices...) |
| Proof / test window | How a change is measured before a saving counts |

## Brand Voice
| Attribute | Means | Doesn't mean | Example line |
|---|---|---|---|
| Plain | Everyday words, short sentences, one number per item | Dumbed down | "1 server too many after 8 pm." |
| Honest | Says how sure it is; "potential" until proven | Hedging everything | "$37 tonight, estimated." |
| Calm | Quiet confidence, no hype | Cold or robotic | "Dinner demand is on track." |
| Helpful | Always names the next step | Bossy | "Check who's on, then decide." |
**Tone by context:** Errors name the problem and the recovery. Sales copy leads with the outcome and the proof method. Never exclamation points.
**Never use (and why):** "saved" for an unverified figure (it is not true yet); invented customers or stats (we have none to cite yet).

## Proof Points
**Metrics:** [NEED: pilot results. The demo runs on a sample restaurant group and its figures must never be presented as customer results.]
**Customers:** [NEED]
**Testimonials:** [NEED]

## Goals
**Business goal:** Clients rely on Coversight instead of POS reports, native POS AI or doing it by hand, with very high daily use.
**Conversion action:** Book a demo / try the sample restaurant. [NEED: confirm the primary CTA for the public site.]
**Current metrics:** [NEED]

## Learnings
| Date | Learning | Evidence | Applies to | Status |
|---|---|---|---|---|

## Changelog
- v1 (2026-12-01) — Initial context, auto-drafted from the repo and Ramidu's product direction.
