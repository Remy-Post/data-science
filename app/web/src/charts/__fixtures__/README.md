# Chart fixtures

Real payloads, and hand-made edge cases, that the chart tests and the `/styleguide/charts` gallery draw.

## Real (never hand-edited)
Produced on branch `v1` at `defd783` (after the API PR #9 merged: session dates, the frozen-row flag) with

```bash
EARNINGS_CACHE_DIR=<temp dir> .venv/bin/python -m app.api.publish --out <temp dir>
```

run from the worktree root, then `v1/live.json`, `v1/meta.json` and `v1/validation.json` copied here byte for byte.
They are the static copy the site serves (`"source": "static"`).

| File | `generated_at_utc` | `data_as_of` | sha256 (first 12) |
|---|---|---|---|
| `live.json` | 2026-11-15T12:32:43Z | 2026-11-13 | bdc1dac51df6 |
| `meta.json` | 2026-11-15T12:32:43Z | 2026-11-13 | 20e4fa5cd138 |
| `validation.json` | 2026-11-15T12:32:43Z | 2023-12-21 (the last validation day) | e5cd32ad7483 |

The live window in `meta.json` runs 2026-11-04 to 2026-12-11 (27 sessions, 8 done). On this payload 19 reports are
scored, 15 are in the common set (4 have no v0 prediction), 2 are not confirmed by a filing (NBIS, ARM).

## Hand-made edge cases (`edge/`)
Small payloads shaped like the real ones (they pass the same payload guard), with invented tickers and numbers. In
every live fixture the scoreboard and the running error are computed from that fixture's own reports by the API's
rules (common set = scored reports where every predictor is present; mean absolute error), so tests can recompute
them. `generated_at_utc` is 2026-11-14T22:00:00Z.

| File | What it covers |
|---|---|
| `live-nothing-scored.json` | three locked predictions, none scored: pending rows (`confirmed: false`, as the API sends for every report without a filing), an empty common set |
| `live-one-report.json` | a single scored report |
| `live-ties.json` | claims equal to each other and to the outcome; two predictors level for the best score |
| `live-unconfirmed.json` | a report whose day is not confirmed by a filing, with its basis note |
| `live-missing-prediction.json` | a report where v0 made no prediction (left out of the common set) |
| `live-ranked.json` | 22 common reports: the scoreboard ranks from 20 on |
| `validation-one-beats.json` | one model whose whole 95% interval lies left of zero and whose Holm-adjusted p-value is 0.007 |
| `validation-no-interval.json` | paired t-test rows without `ci95_low` and `ci95_high` |
| `validation-empty.json` | only the baseline was run |

## Part B: real payloads (never hand-edited)
Produced the same way, on branch `v1` at `715ec00` (the `v1-charts-b` worktree), with the same command, then copied byte for byte:
`v1/events.json`, `v1/surface.json` and `v1/companies/{AAPL,CSCO,NVDA,ARM}.json` (the static copy the site serves, `"source": "static"`).

| File | `generated_at_utc` | `data_as_of` | sha256 (first 12) |
|---|---|---|---|
| `events.json` | 2026-11-17T16:48:23Z | 2026-11-03 | 70dee387a8be |
| `surface.json` | 2026-11-17T16:48:23Z | 2026-11-13 | d7de22ef612a |
| `companies/AAPL.json` | 2026-11-17T16:48:23Z | 2026-11-13 | df27eb4b6053 |
| `companies/CSCO.json` | 2026-11-17T16:48:23Z | 2026-11-13 | 7b402b453916 |
| `companies/NVDA.json` | 2026-11-17T16:48:23Z | 2026-11-13 | e0fb7bcc71eb |
| `companies/ARM.json` | 2026-11-17T16:48:23Z | 2026-11-13 | 7827425f1051 |

`events.json` holds 7,018 reports by 101 companies (46 more had no clean move), 2004-08-23 to 2026-11-03. `surface.json` holds 110
companies and 8 sessions (2026-11-04 to 2026-11-13); 19 have reported, 17 report soon, 74 have no report in the window; 61 of its 880
cells have no value and 266 are from Cboe's theoretical values. The four companies were chosen for what they show: `AAPL` has no report in
the window (its newest past report ends on the reaction day, so the days after it are missing), `CSCO` reported (after close on Nov 11,
filed Nov 12, reaction day Nov 13), `NVDA` reports on Nov 17 after close (after the last session of the grid), `ARM` listed in 2023 and has
no earlier reports with prices.

## Part B: hand-made edge cases (`edge/`)
Invented tickers and numbers, shaped like the real payloads (they pass the same guards). `generated_at_utc` is 2026-11-14T22:00:00Z.

| File | What it covers |
|---|---|
| `events-small.json` | 84 reports over 2019-2025 by six companies, three of them technology: a small history (the split spans, few years) |
| `events-few.json` | 12 reports: too few to say what a typical move is |
| `events-rail.json` | 200 reports, three of them (90, 95 and 120 points) far above the rest: one sits on the top rail |
| `events-one-group.json` | 45 reports, none technology: the comparison has a group with nothing in it |
| `events-empty.json` | no reports |
| `surface-small.json` | nine companies, five sessions: a report whose peak was a session before its last close, a missing cell after the release, a report with no cell after it, theoretical cells, an all-empty row |
| `surface-none-reported.json` | the same grid without the companies that reported |
| `surface-empty.json` | no companies and no sessions |
| `company-missing-days.json` | four reports of one company, one with two closes missing inside the path, one with no typical-day size, one whose reaction day is not in yet |
| `company-one-path.json` | one past report |
| `company-implied-gaps.json` | an implied history with a session without a value and one cell from theoretical values |
| `company-implied-report-first-day.json` | a report whose reaction day is the first session of the history: nothing before it to compare |

## Part B: PROVISIONAL, for chart 10 (the break) (`provisional/`)
`live.reports[]` does not carry `price_path`, `sigma20`, `results_day` or `results_session` yet (they are being added: see
"Data follow-ups for F1" in docs/v1/CHARTS.md). `provisional/live-break.json` is the real `live.json` above with those four fields
added to every report, **derived here and not by the API**: `price_path` is, for trading days -20 to +3 around the reaction day,
`{offset, date, close}` with the adjusted close indexed to the last close before the reaction day (= 100), from the project's own price
files (`data/raw/prices/tiingo`) and trading calendar (`src.tradingcal`) by the same rule as `app/api/v1/companies.py::price_path`; days
past the last bar in the price files have a date from the live window and `close: null`; `sigma20` is the sample standard deviation
(ddof=1) of the 20 daily returns ending at the last close before the report (`src/labels.py::trailing_sd`'s rule); `results_day` and
`results_session` are the New York day and part of day (before 09:30 `pre_market`, to 16:00 `intraday`, else `after_close`) of
`filing_accepted_utc`, and null without a filing. When the real payload arrives, its shape may differ (field names, an offset list instead
of a path, the days after the last bar): see the one `TODO(price-path)` in `src/charts/breakData.ts`. The files beside it are cut from it:
`live-break-one.json` (CSCO only), `live-break-gaps.json` (AMAT and QCOM, QCOM with no options estimate, no v0 and two closes missing),
`live-break-pending.json` (CSCO and AMAT and a pending report that must never be stepped to) and `live-break-none.json` (nothing).

