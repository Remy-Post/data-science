# Chart fixtures

Real payloads, and hand-made edge cases, that the chart tests and the `/styleguide/charts` gallery draw.

## Real (never hand-edited)
Produced on branch `v1` with

```bash
EARNINGS_CACHE_DIR=<temp dir> .venv/bin/python -m app.api.publish --out <temp dir>
```

run from the worktree root, then `v1/*.json` copied here byte for byte (they are the static copy the site serves, `"source": "static"`).
They were last refreshed on the merge with the real API contract: see the table below ("Refreshed on the merge...").

The live window in `meta.json` runs 2026-11-04 to 2026-12-11 (27 sessions, 10 done). On this payload 19 reports are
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

## Refreshed on the merge with the real API contract (PRs #10 and #12)
Every real file here (`live.json`, `meta.json`, `validation.json`, `events.json`, `surface.json`, `companies/*.json`) was produced again on
branch `v1` at `eed2561` (merged into `v1-charts-b`), with the same command and copied byte for byte. `live.json` now carries, on every
report, `price_path` (a list of `{day, date, close}` for trading days -20 to +3 around the reaction day, indexed to the last close before
the report = 100; it stops at the newest bar on file, a day without a bar has `close: null`, and the whole field is null when the last
close before the report is missing), `sigma20`, `sigma20_preclose`, `results_day` and `results_session`.

| File | `generated_at_utc` | `data_as_of` | sha256 (first 12) |
|---|---|---|---|
| `live.json` | 2026-11-18T13:53:45Z | 2026-11-13 | 9db490c9e371 |
| `meta.json` | 2026-11-18T13:53:45Z | 2026-11-13 | a36ed16ebfea |
| `validation.json` | 2026-11-18T13:53:45Z | 2023-12-21 (the last validation day) | c9236f75b2d4 |
| `events.json` | 2026-11-18T13:53:45Z | 2026-11-03 | ee8ae2481a5e |
| `surface.json` | 2026-11-18T13:53:45Z | 2026-11-13 | dfe3fa9a8ece |
| `companies/AAPL.json` | 2026-11-18T13:53:45Z | 2026-11-13 | 920366672fbd |
| `companies/CSCO.json` | 2026-11-18T13:53:45Z | 2026-11-13 | 8a9b70069429 |
| `companies/PANW.json` | 2026-11-18T13:53:45Z | 2026-11-13 | acbd8cf28b6d |
| `companies/ARM.json` | 2026-11-18T13:53:45Z | 2026-11-13 | 7a9b455d8db3 |

The live window in `meta.json` runs 2026-11-04 to 2026-12-11. The live data is as of Nov 13: 19 reports scored (the two not confirmed by a
filing are NBIS and ARM; QCOM, MELI, ARM and APP have no v0 prediction). `events.json` holds 7,018 reports by 101 companies (46 more had no
clean move), 2004-08-23 to 2026-11-03. `surface.json` holds 110 companies and 8 sessions (2026-11-04 to 2026-11-13): 19 reported, 17 report
soon, 74 have no report in the window; 61 of its 880 cells have no value and 266 are from Cboe's theoretical values. The company files were
chosen for what they show: `AAPL` has no report in the window (its newest past report ends on the reaction day, so the days after it are
missing), `CSCO` reported (after close on Nov 11, results Nov 12, reaction day Nov 13), `PANW` reports on Nov 18 after close (after the last
session of the grid), `ARM` listed in 2023 and has no earlier reports with prices.

## Hand-made edge cases (`edge/`), chart kit part B
Invented tickers and numbers where a payload is built by hand, shaped like the real ones (they pass the same guards); the `live-break-*` ones
and the `company-*` ones are cut or edited from the real files above. `generated_at_utc` of the invented ones is 2026-11-14T22:00:00Z.

| File | What it covers |
|---|---|
| `events-small.json` | 84 reports over 2019-2025 by six companies, three of them technology: a small history |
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
| `live-break-one.json` | the real live payload cut to CSCO |
| `live-break-no-options.json` | QCOM (real, no v0) with its options estimate removed and two closes missing, and AMAT |
| `live-break-no-band.json` | CSCO with `sigma20_preclose` null: no typical-day band |
| `live-break-pending.json` | CSCO and AMAT, a pending report (no outcome, no path) and a scored one with no path: neither is ever stepped to |
| `live-break-none.json` | no reports |

## The company list (`companies.json`)
The real `companies` payload (the universe: 110 companies with their number of past reports and whether they report in the live window), the static
copy the site serves (`"source": "static"`, `generated_at_utc` 2026-11-18T15:01:44Z, `data_as_of` 2026-11-13), produced with the same command as above
and copied byte for byte. The company page validates a ticker against it and takes its previous and next company from it. Nine of its companies have no
past report (ARM, ASML, AZN, CCEP, FER, GOOG, NBIS, PDD, TRI), and NVDA has no report in the live window.
