# Earnings-day moves in Nasdaq-100 tech stocks (COMP-4112 project)

Can free, pre-release data predict how far a Nasdaq-100 stock moves on its earnings day,
better than (a) its own past earnings moves and (b) the move priced into its options?
Plan and design: [PLAN.md](PLAN.md), [docs/PLAN_DETAILS.md](docs/PLAN_DETAILS.md),
[docs/EDGE_CASES.md](docs/EDGE_CASES.md), [docs/RESOURCES.md](docs/RESOURCES.md).

## Live data collection (running since 2026-11-04)
`.github/workflows/options-snapshot.yml` runs `python -m collectors.options_snapshot` at
19:37 and 21:23 UTC on weekdays (2:37 and 4:23 pm EST) and commits Cboe's delayed option
chains to `data/live/options/YYYY-MM-DD/`. The commit history is the timestamp record for
the pre-registered live test.

## Setup
```bash
uv venv --python 3.13 .venv && source .venv/bin/activate
uv pip install -r requirements.txt
cp .env.example .env   # then add the Tiingo and Alpha Vantage keys
```

More sections (pipeline, how to reproduce every table, tests) are added as the project is built.
