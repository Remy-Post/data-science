# Story fixtures

Real payloads for the two resources the story reads that the chart fixtures (`src/charts/__fixtures__`) do not hold, copied byte for
byte from the local API run from the repo root:

```bash
EARNINGS_CACHE_DIR=<temp dir> .venv/bin/python -m uvicorn app.api.server:app --port 8793
curl localhost:8793/api/v1/health      > health.json
curl localhost:8793/api/v1/companies/NVDA > NVDA.json
```

Fetched 2026-11-18 14:07 UTC, from the same data as the chart fixtures (data to 2026-11-13; the processed tables are behind the raw
files, so `health.events.filings` is 7,625 while `provenance` says the SEC file has 7,635 rows). `provenance` is the v1 API's own: per dataset the rows summed over its files (prices 534,602 rows in 112 files, earnings histories 9,859 in 109) and the newest retrieval; `events.timing_checked` is the count behind `timing_agree_rate`. They carry `"source": "live"` because
the API produced them.
