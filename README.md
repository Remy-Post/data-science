# Earnings-day moves in Nasdaq-100 stocks (COMP-4112 project)

Can free, pre-release data predict how far a Nasdaq-100 stock moves on its earnings day,
better than (a) its own past earnings moves and (b) the move priced into its options?
Plan and design: [PLAN.md](PLAN.md), [docs/PLAN_DETAILS.md](docs/PLAN_DETAILS.md),
[docs/EDGE_CASES.md](docs/EDGE_CASES.md), [docs/RESOURCES.md](docs/RESOURCES.md).

## Live data collection (running since 2026-11-04)
`.github/workflows/options-snapshot.yml` runs `python -m collectors.options_snapshot` at
19:37 and 21:23 UTC on weekdays (2:37 and 4:23 pm EST) and commits Cboe's delayed option
chains to `data/live/options/YYYY-MM-DD/`. The commit history is the timestamp record for
the live test: each prediction is committed before its release.

Each snapshot run then calls `python -m src.live predict --horizon 1`, which appends to
`data/live/predictions.csv` a prediction of every live model (`LIVE_MODELS` in `src/live.py`:
the baseline B0, then each frozen model in `models/`) for every report up to the next
session. Rules: one prediction per (report, model, version), made by the first run that sees
the report and never rewritten; nothing is predicted once the release may be out (after-close
reports from the 4 pm close, pre-market reports from 6 am ET), nor once an Item 2.02 8-K for the
company is on file within 45 days before the calendar's date (the report came out early); if
two overlapping runs both register an event, the row with the earliest `created_at_utc` counts;
a row predicted from a price file more than 3 sessions behind says so in `notes`; a frozen model's inputs come
from `src.live.live_features`, which reuses the model table's feature functions with the
last close in the price files (`asof_close_date`) as the end of every window.
`daily-data.yml` (23:45 UTC) repeats the prediction step as a backup after refreshing prices.

## Setup
```bash
uv venv .venv                     # picks Python 3.15 from .python-version
uv pip install --only-binary :all: -r requirements.txt
cp .env.example .env              # then add the Tiingo and Alpha Vantage keys
.venv/bin/python -m pytest -q     # about 1,700 tests
```
Without uv: create a Python 3.13+ virtual environment and run
`python -m pip install -r requirements.txt`.

### Python version
| | Version | Why |
|---|---|---|
| Default interpreter (`.python-version`) | **3.15** (newest stable; 3.15.2 on 2026-11-04) | latest bug-fix-supported CPython (support to 2031-10); every pinned library ships 3.15 wheels and the full suite passes |
| Minimum (`requires-python`) | 3.13 | the version the course's Python How-To Guide was tested with (3.13.16, same library versions) |
| Tested in CI (`.github/workflows/tests.yml`) | 3.13, 3.14, 3.15 | every push that touches code |
| Next CPython (3.16, alpha) | informational CI job, collectors only | NumPy, pandas, SciPy, scikit-learn and Matplotlib publish no 3.16 wheels yet |

Code is therefore written for 3.13 (no newer-only syntax). The scheduled data jobs run on the
default interpreter, always at its newest patch release (`check-latest`).

### Dependencies
`pyproject.toml` is the source of truth: the course stack pinned exactly (NumPy 2.5.4,
pandas 3.0.6, Matplotlib 3.11.2, seaborn 0.13.2, SciPy 1.18.1, scikit-learn 1.9.1) plus a
`dev` group (pytest, nbconvert, ipykernel). `requirements.txt` is the fully resolved lock
(every transitive package pinned, valid on macOS/Linux/Windows and Python 3.13+), regenerated
after any change to `pyproject.toml` with the command in its header. `uv.lock` is uv's native
lock of the same resolution (same versions as `requirements.txt`; refresh it with `uv lock`
alongside, and check with `uv lock --check`). The data collectors in
`collectors/` use only the standard library.

## Reproduce
Set up the venv as in Setup above, then:
```bash
.venv/bin/python -m src.run_all          # offline, no API keys needed
.venv/bin/python -m pytest -q
```
`src.run_all` runs `src.evaluate --final` (the validation, then the one test-set run), `src.live score` (the live
pilot tables and figure), and executes every notebook in `notebooks/`, stopping at the first failing step. Tables go
to `reports/tables`, figures to `reports/figures`.

`data/processed` was rebuilt on December 6 with Alpha Vantage report dates choosing the earnings filing for almost
every event (the first build, of Nov 4, used a 45-day rule for 82% of them). The live model in `models/` was trained
on that first build and is unchanged. To reproduce the first build's results, check out the git tag
`frozen-2026-11-04`; `reports/tables/sensitivity_frozen_build.csv` keeps its H1 test results. `--rebuild` regenerates
`data/processed` from the committed raw data (`src.events`, `src.labels`, `src.fundamentals`, `src.features`, see below).

## Rebuilding the processed data
Every file in `data/processed` is derived offline, deterministically, from the committed raw data
(`data/raw`, `config/`), in this order:
```bash
.venv/bin/python -m src.events         # events.csv, events_dropped.csv, events_summary.json
.venv/bin/python -m src.labels         # labels.csv, labels_dropped.csv
.venv/bin/python -m src.fundamentals   # fundamentals_pit.csv
.venv/bin/python -m src.features       # model_table.csv (re-runs the leakage audit)
.venv/bin/python -m src.evaluate       # validation tables and figures (never the test set)
```
`press_text_features.csv` is the exception: `collectors.press_text` builds it from the SEC
filing texts, which are a git-ignored cache (SEC is reached from GitHub Actions only), so the
committed copy is an input here. Rebuild after new Alpha Vantage histories arrive (they change
the SEC/AV matching of events, `fiscal_q` and `hist_abs_surprise4`); the real-data parity test in
`tests/test_live_models.py` reports an expected failure (xfail) with a "rebuild" message while
`data/processed` is behind.

## Web app (earnings.academic.remypost.me)
A read-only dashboard of the live test, the validation results and the data's health, at
<https://earnings.academic.remypost.me>.
- `app/api`: FastAPI. Public reads (`/api/snapshot`, assembled from the committed files by
  `app/api/data.py`). It can also run a fixed set of quota-free jobs (tests, dry runs) behind a bearer
  token (`APP_RUN_TOKEN` in `.env`). It never pre-registers a prediction.
- `app/web`: React + TypeScript (Vite, React Router, Tailwind CSS 4 over the design tokens in
  `src/styles/tokens.css`). Rules: [app/web/DESIGN.md](app/web/DESIGN.md). `npm run check` runs types, lint,
  tests, the build and the checks on `dist/`; `npm run shots -- /styleguide /live` takes screenshots at six
  widths in both themes and runs axe (see `app/web/scripts/shots.mjs`).
- `deploy/`: the site is built and served on the Oracle box. The API runs on the project Mac, which the box
  reaches through a reverse SSH tunnel. While the Mac is offline the site shows a static copy pushed every
  5 minutes. See [deploy/README.md](deploy/README.md).
```bash
uv pip install fastapi==0.162.0 uvicorn==0.54.0 httpx==0.28.1   # the `app` dependency group
.venv/bin/python -m uvicorn app.api.server:app --port 8765         # API on localhost
npm --prefix app/web install && npm --prefix app/web run dev       # http://localhost:5173
```
