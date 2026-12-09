# COMP-4112 project plan: earnings-day moves, Nasdaq-100 tech
Build the whole project in this folder by **Mon Dec 14, 2026, 11 pm ET** (aim Dec 13). Read first: [spec](<COMP-4112 Project Spec.pdf>), [details](docs/PLAN_DETAILS.md), [edge cases](docs/EDGE_CASES.md), [resources](docs/RESOURCES.md). Rubric: problem 20, data 30, methods 20, results 20, report 10.

## Question (idea #16)
Before a Nasdaq-100 company reports, can free pre-release data predict the size of its earnings-day move better than (a) its own past moves and (b) the options-implied move? Focus on tech (`in_ndxt_2026_05_01`), compared with non-tech. Targets: `abs_move` (regression), `big_move` = |move| > 2·σ20 (classification). Side question: do AI-heavy names move more than options imply?
**Contribution:** a pre-registered live test against options prices, on data collected for this project (not googleable).

## Step 0 (today, before 16:00 ET)
Create private repo `Remy-Post/data-science` (no licence) and start the Cboe snapshot job: GitHub Actions at 19:37 and 21:23 UTC on weekdays. QCOM, ARM, APP and MELI report after today's close.

## Data (keys in `.env`; log every pull in `data/_provenance.csv`)
SEC 8-K Item 2.02 events + XBRL facts (timestamps are UTC) · Tiingo daily prices 2004→ · Cboe chains, implied move = ATM straddle mid ÷ spot · Alpha Vantage EPS history · VIX, NASDAQ100. Start from `config/universe.csv` (110 verified tickers) and `collectors/`.

## Pipeline
collectors (cached, resumable) → events → labels → features → models → evaluate → notebooks: quality, EDA, models, live.

## Features (end at the last close before the release)
Mean/max |move| over the last 4/8 events · σ20, σ60 · 20-day run-up · 250-day β to QQQ · log market cap · volume ratio · VIX · session · revenue growth and R&D/revenue filed before the event · past |surprise| · prior-quarter AI-keyword rate.

## Models (class methods)
Baseline (mean of last 8 |moves|) · linear regression · kNN · logistic regression · k-means profiles · later if taught: MLP, naive Bayes, PCA. Code kNN and least squares by hand once and match sklearn.

## Validation
Train ≤2021, val 2022–23, test 2024–26; no shuffling; `Pipeline` fit on train only. MAE, R²; confusion matrix, accuracy, precision/recall, ROC-AUC; paired t-test vs the baseline. Live (~35 reports, Nov 5–Dec 11): commit each prediction before its release (baseline until a model is frozen; see details §7) and report hypothetical straddle P&L (no real trades).

## Must-handle (full list in EDGE_CASES.md)
UTC→ET via `zoneinfo` · session → reaction day, holidays · duplicate, late and amended 2.02s · 6-K filers excluded · GOOG/GOOGL by CIK · adjusted vs raw prices · leakage · course IQR · options quality · API limits.

## Conventions
Course stack ([Python How-To Guide](<../../Resources/COMP-4112 Python How-To Guide.pdf>)): Python 3.13, NumPy 2.5, pandas 3.0, Matplotlib 3.11, seaborn 0.13, SciPy 1.18, scikit-learn 1.9 · `ddof=1` · heatmap `annot=True, fmt='.2f', cmap='coolwarm'` · Okabe-Ito colours · seed 42 · pinned deps · docstrings · `pytest`.

## Key references (the rest are in RESOURCES.md)
[Detailed Notes §4–5](<../../Resources/Detailed Notes.pdf>) · [Formula Sheet](<../../Resources/COMP-4112 Formula Sheet (Slides).pdf>) · [SEC API](https://www.sec.gov/edgar/sec-api-documentation) · [Cboe chain](https://cdn.cboe.com/api/global/delayed_quotes/options/NVDA.json) · [Tiingo](https://www.tiingo.com/documentation/end-of-day)

## Deliverables
Repo · report (problem, data, robustness, methods, code, results, limitations) · zip of report, code and data.

## Timeline
Nov 4–6 setup and snapshots · 7–13 events, labels, checks · 14–22 models (A2 ~wk 11) · 23–Dec 1 evaluation · Dec 3 Test 2 · 4–10 live results · 11–13 report · 14 submit

## Still to do
Tiingo and Alpha Vantage keys · `gh auth login` · Lakehead database answer (RESOURCES §G).
