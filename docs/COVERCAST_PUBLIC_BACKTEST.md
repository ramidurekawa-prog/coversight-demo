# Covercast on public restaurant data

The first time Covercast has been graded on real restaurants' sales instead of
the sample. Run on 2026-12-10 with `scripts/covercast-public-backtest.mjs`.

**Source.** Three free datasets from Maven Analytics' Data Playground
(mavenanalytics.io/data-playground): *Pizza Place Sales* (one pizza shop, all
of 2015), *Restaurant Orders* (one restaurant, Jan to Mar 2023) and *Coffee
Shop Sales* (three coffee shops, Jan to Jun 2023). The files are not in this
repository; download them and pass their folders to the script.

**How.** Every order is turned into the same stored order rows a Toast sync
keeps, then read by the same reader (`seriesFromOrders`), the same model pick
(`pickModels`) and the same backtest (`backtestDays`, `backtestHours`) the app
uses. Each forecast is made from earlier days only. When a model was picked,
only days that played no part in picking or confirming it are scored.

**Read it with care.**

- None of these datasets records guests, so "orders" stands in for covers.
- Day parts are Covercast's services: lunch before 4 pm, dinner from 4 pm. The
  coffee shops close in the early evening, so their "dinner" is a thin tail.
- Restaurant Orders has 90 days, so only its last 16 are scored; treat it as a
  sanity check, not a grade.
- A hit is a day-ahead forecast within 10% (or 20%) of what happened.
- "Usual-night error" is the old method (average of recent same weekdays) on
  the same days.

## Results

| Dataset | Figure | Day part | Hit within 10% | Hit within 20% | Error (WAPE) | Usual-night error | Days scored |
|---|---|---|---|---|---|---|---|
| Pizza Place Sales (1 shop, 2015) | Orders | Whole day | 61.2% | 80.0% | 12.3% | 12.6% | 85 |
| Pizza Place Sales (1 shop, 2015) | Orders | Lunch (before 4 pm) | 46.8% | 75.9% | 13.9% | 14.0% | 79 |
| Pizza Place Sales (1 shop, 2015) | Orders | Dinner (4 pm on) | 48.1% | 75.9% | 14.5% | 15.5% | 79 |
| Pizza Place Sales (1 shop, 2015) | Sales | Whole day | 49.4% | 81.2% | 13.9% | 13.8% | 85 |
| Pizza Place Sales (1 shop, 2015) | Sales | Lunch (before 4 pm) | 39.2% | 67.1% | 16.9% | 17.2% | 79 |
| Pizza Place Sales (1 shop, 2015) | Sales | Dinner (4 pm on) | 50.6% | 70.9% | 13.8% | 15.3% | 79 |
| Restaurant Orders (1 restaurant, Q1 2023) | Orders | Whole day | 75.0% | 93.8% | 8.2% | 7.9% | 16 |
| Restaurant Orders (1 restaurant, Q1 2023) | Orders | Lunch (before 4 pm) | 46.7% | 73.3% | 14.8% | 14.5% | 15 |
| Restaurant Orders (1 restaurant, Q1 2023) | Orders | Dinner (4 pm on) | 53.3% | 93.3% | 10.0% | 11.4% | 15 |
| Restaurant Orders (1 restaurant, Q1 2023) | Sales | Whole day | 43.8% | 81.3% | 12.8% | 11.4% | 16 |
| Restaurant Orders (1 restaurant, Q1 2023) | Sales | Lunch (before 4 pm) | 33.3% | 53.3% | 22.6% | 21.4% | 15 |
| Restaurant Orders (1 restaurant, Q1 2023) | Sales | Dinner (4 pm on) | 60.0% | 73.3% | 12.5% | 13.2% | 15 |
| Coffee Shop Sales: Lower Manhattan (H1 2023) | Orders | Whole day | 64.4% | 91.1% | 9.2% | 14.8% | 45 |
| Coffee Shop Sales: Lower Manhattan (H1 2023) | Orders | Lunch (before 4 pm) | 62.8% | 97.7% | 8.8% | 15.4% | 43 |
| Coffee Shop Sales: Lower Manhattan (H1 2023) | Orders | Dinner (4 pm on) | 14.3% | 40.5% | 26.2% | 26.0% | 42 |
| Coffee Shop Sales: Lower Manhattan (H1 2023) | Sales | Whole day | 44.4% | 82.2% | 13.5% | 18.1% | 45 |
| Coffee Shop Sales: Lower Manhattan (H1 2023) | Sales | Lunch (before 4 pm) | 41.9% | 72.1% | 14.4% | 19.8% | 43 |
| Coffee Shop Sales: Lower Manhattan (H1 2023) | Sales | Dinner (4 pm on) | 23.8% | 47.6% | 23.7% | 25.6% | 42 |
| Coffee Shop Sales: Hell's Kitchen (H1 2023) | Orders | Whole day | 40.0% | 77.8% | 14.2% | 17.0% | 45 |
| Coffee Shop Sales: Hell's Kitchen (H1 2023) | Orders | Lunch (before 4 pm) | 20.9% | 67.4% | 17.5% | 20.1% | 43 |
| Coffee Shop Sales: Hell's Kitchen (H1 2023) | Orders | Dinner (4 pm on) | 11.6% | 34.9% | 31.5% | 29.4% | 43 |
| Coffee Shop Sales: Hell's Kitchen (H1 2023) | Sales | Whole day | 44.4% | 73.3% | 13.8% | 17.8% | 45 |
| Coffee Shop Sales: Hell's Kitchen (H1 2023) | Sales | Lunch (before 4 pm) | 14.0% | 62.8% | 18.5% | 22.7% | 43 |
| Coffee Shop Sales: Hell's Kitchen (H1 2023) | Sales | Dinner (4 pm on) | 11.6% | 25.6% | 32.4% | 29.6% | 43 |
| Coffee Shop Sales: Astoria (H1 2023) | Orders | Whole day | 48.9% | 84.4% | 12.8% | 17.2% | 45 |
| Coffee Shop Sales: Astoria (H1 2023) | Orders | Lunch (before 4 pm) | 34.9% | 65.1% | 16.9% | 18.7% | 43 |
| Coffee Shop Sales: Astoria (H1 2023) | Orders | Dinner (4 pm on) | 16.3% | 53.5% | 28.2% | 31.7% | 43 |
| Coffee Shop Sales: Astoria (H1 2023) | Sales | Whole day | 44.4% | 82.2% | 13.9% | 17.2% | 45 |
| Coffee Shop Sales: Astoria (H1 2023) | Sales | Lunch (before 4 pm) | 30.2% | 58.1% | 19.0% | 19.4% | 43 |
| Coffee Shop Sales: Astoria (H1 2023) | Sales | Dinner (4 pm on) | 23.3% | 53.5% | 26.1% | 28.1% | 43 |

| Dataset | Days on file | Scored | Model | Week total error | Range held (80% range) |
|---|---|---|---|---|---|
| Pizza Place Sales (1 shop, 2015) | 358 (2015-01-01 to 2015-12-31) | 2015-10-03 to 2015-12-31 | v1 | 11.8% | 70.9% |
| Restaurant Orders (1 restaurant, Q1 2023) | 90 (2023-01-01 to 2023-03-31) | 2023-03-16 to 2023-03-31 | v1 | 2.5% | 80.0% |
| Coffee Shop Sales: Lower Manhattan (H1 2023) | 181 (2023-01-01 to 2023-06-30) | 2023-05-17 to 2023-06-30 | v1 | 6.0% | 90.7% |
| Coffee Shop Sales: Hell's Kitchen (H1 2023) | 181 (2023-01-01 to 2023-06-30) | 2023-05-17 to 2023-06-30 | v1 | 9.8% | 81.4% |
| Coffee Shop Sales: Astoria (H1 2023) | 181 (2023-01-01 to 2023-06-30) | 2023-05-17 to 2023-06-30 | v1 | 5.8% | 83.7% |

## What it says

- **Whole day, day ahead:** Covercast lands within 20% of the day's orders on
  78% to 94% of days, and within 10% on 40% to 75%, depending on the
  restaurant. Its error is 8% to 14% (WAPE).
- **Against the usual-night method:** clearly better on the three coffee shops
  (orders error 9 to 14% against 15 to 17%), roughly even on the pizza shop
  and the restaurant. It does not yet earn the claim "more accurate than a
  simple average" on every restaurant.
- **By day part:** a day part misses more than the whole day: 9% to 18% on
  the orders of the pizza shop's and the restaurant's lunch and dinner and the
  coffee shops' daytime. A thin day part, like a coffee shop's evening, is
  missed by 26% to 32%, so a day part's range should be shown wide
  and its staffing call held to the floor's minimum.
- **Range:** the 80% range held on 71% to 91% of days. On the pizza shop
  (scored Oct to Dec, through the holidays) it held on 71%, short of 80%: the
  range is too narrow on holiday weeks with only one year of history.

## Nightly self-grade

Already wired before this report: the 4:30 am `mise` job keeps every forecast
as issued and scores it the next morning (`server/forecast-issued.ts`,
`lib/data/forecast/scorecard.js`), by kind of night and by service, for
restaurants on their own data. The sample is never scored. This report adds
the hit rate (`hitRate()` in `lib/data/forecast/engine.js`) to the backtest's
day and day-part results; it changes no forecast.
