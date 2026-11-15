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
