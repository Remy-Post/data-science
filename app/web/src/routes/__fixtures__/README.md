# Page fixtures

`health.json` is the real health payload, the static copy the site serves (`"source": "static"`), produced on branch
`v1-pages` at `715ec00` with

```bash
EARNINGS_CACHE_DIR=<temp dir> .venv/bin/python -m app.api.publish --out <temp dir>
```

run from the worktree root, then `v1/health.json` copied byte for byte (`generated_at_utc` 2026-11-17T17:07:22Z,
`data_as_of` 2026-11-13, sha256 4b65ca0a095b). On it both scheduled jobs committed after their latest start, 12 option
snapshot runs are listed, 112 price files of which 93 are more than five sessions behind, 109 of 110 Alpha Vantage
histories are in (GOOG is missing) and the processed data needs a rebuild for 78 tickers. The live and meta payloads the
page tests use are the chart fixtures in `src/charts/__fixtures__/`.

`jobs.json` is the shape `/api/jobs` answers (and `/data/jobs.json` carries, with `runs_enabled` false): three of the real job
entries from `app/api/jobs.py`, no runs. `scripts/smoke.mjs` serves these and the chart fixtures for every `/api/*` and `/data/*`
request the pages make, so the smoke test needs no API.
