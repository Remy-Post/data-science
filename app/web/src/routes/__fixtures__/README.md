# Page fixtures

`health.json` is the real health payload, the static copy the site serves (`"source": "static"`), produced with

```bash
EARNINGS_CACHE_DIR=<temp dir> .venv/bin/python -m app.api.publish --out <temp dir>
```

run from the repo root (the API adds each job's `recent` commits, `scheduled`, `cron` and
`history_available`, and `processed.table_present`), then `v1/health.json` copied byte for byte (`generated_at_utc`
2026-11-18T13:51:15Z, `data_as_of` 2026-11-13, sha256 2767e97b53f1). On it both scheduled jobs have a run for every scheduled start of
the last nine days (the options snapshot at 19:37 and 21:23 UTC and the daily data at 23:45 UTC, Monday to Friday; SEC collection has
no schedule), 12 option snapshot runs are listed (the newest from Nov 14: the data folder is older than the job's last commit),
112 price files of which 93 are more than five sessions behind (EA and WBD end in August and October), 109 of 110 Alpha Vantage
histories are in (GOOG is missing) and the processed data needs a rebuild for 78 tickers. The live and meta payloads the page tests
use are the chart fixtures in `src/charts/__fixtures__/`.

`provenance` and `events` come from the v1 API (see `src/story/__fixtures__/health.json`): each dataset's rows summed over its files, with its `files` count, and `events.timing_checked`.

`jobs.json` is the shape `/api/jobs` answers (and `/data/jobs.json` carries, with `runs_enabled` false): three of the real job
entries from `app/api/jobs.py`, no runs. `scripts/smoke.mjs` serves these and the chart fixtures for every `/api/*` and `/data/*`
request the pages make, so the smoke test needs no API.
